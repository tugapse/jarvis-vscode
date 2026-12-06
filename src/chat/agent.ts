import { AgentEvent, AgentRunRequest, JarvisClient } from "../api/client";
import { ContextInfo, Step } from "../history";

type Post = (msg: unknown) => void;

export type AgentStep = Step;

export interface AgentTurnResult {
  text: string;
  steps: AgentStep[];
  sessionId?: string;
  reason?: string;
  stats: { ms: number; tokens: number };
  /** The run's context use at its last model call (status events), if the server sent it. */
  context?: ContextInfo;
}

// tool_call only drives the phase line: its tool_result becomes the step (one line per tool).
const STEP_TYPES = new Set(["tool_result", "info", "error", "header"]);
const FAILED = new Set(["ERROR", "FAILED", "DENIED", "UNAUTHORIZED", "NEEDS_APPROVAL"]);
// `task` is the agent's latest narration ("Checking requirements_dev.txt…"): while the model works
// the phase line shows what it is doing rather than a generic "thinking…" / "writing…".
const PHASE: Record<string, (e: AgentEvent, task: string) => string> = {
  llm_request: (e, task) => `${who(e)}${task || "thinking"}…`,
  thought: (e, task) => `${who(e)}${task || "thinking"}…`,
  token: (e, task) => `${who(e)}${task || "writing"}…`,
  tool_call: (e) => `${who(e)}running ${toolText(e) || firstLine(e.text) || "a tool"}…`,
  tool_result: (e, task) => `${who(e)}${task || "reading the tool result"}…`,
  status: (e) => `${who(e)}${firstLine(e.text) || "working"}`,
  permission: (e) => `Waiting for your approval: ${e.tool}`,
};

function who(e: AgentEvent): string {
  return e.agent ? `${e.agent}: ` : "";
}

/** "read_file hello.py": the tool and its first parameter, as short as possible. */
function toolText(e: AgentEvent): string {
  const tool = String(e.data?.tool ?? e.tool ?? "");
  if (!tool) return "";
  const params = (e.data?.params ?? e.params) as Record<string, unknown> | undefined;
  const first = params && typeof params === "object" ? Object.values(params)[0] : undefined;
  let arg = Array.isArray(first) ? first.join(", ") : typeof first === "string" ? first : first === undefined ? "" : JSON.stringify(first);
  arg = arg.replace(/^@ROOT\/?/, "").split("\n")[0];
  if (arg.length > 60) arg = arg.slice(0, 57) + "…";
  return arg ? `${tool} ${arg}` : tool;
}

function resultStatus(e: AgentEvent): string {
  const result = e.data?.result as { status?: unknown } | undefined;
  return String(result?.status ?? "").toUpperCase();
}

function firstLine(text?: string): string {
  return (text ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 100) ?? "";
}

/**
 * Runs one agent turn (POST /api/v1/agent/runs) and mirrors its events into the chat message
 * `msgId`: the agent's messages become the reply text, tool calls and results become steps,
 * permission requests become cards with Yes / No / Always.
 *
 * Raw model tokens are not shown as the reply (agents stream their tool calls too); they only
 * drive the live phase line. The reply is built from `message` / `question` events; servers with
 * API level 5 also stream the answer as it is written (`answer_token`), shown until its message.
 */
export async function runAgentTurn(
  client: JarvisClient,
  req: AgentRunRequest,
  post: Post,
  msgId: number,
  signal: AbortSignal,
  onRunId: (runId: string) => void,
): Promise<AgentTurnResult> {
  const started = Date.now();
  const steps: AgentStep[] = [];
  let text = ""; // the agents' messages so far
  let live = ""; // the answer being written (answer_token events), until its message arrives
  let tokens = 0;
  let sessionId: string | undefined;
  let reason: string | undefined;
  let lastPhase = "";
  let task = ""; // the latest narration of the run, shown on the phase line
  let answering = false; // answer_token since the last model call: the reply itself is being written
  let context: ContextInfo | undefined;

  const show = () => post({ type: "setText", text: live.trim() ? (text ? `${text}\n\n${live}` : live) : text });
  const addText = (t: string) => {
    const clean = t.trim();
    live = "";
    if (clean && !text.includes(clean)) text += (text ? "\n\n" : "") + clean;
    show();
  };
  const phase = (p: string) => {
    if (p && p !== lastPhase) {
      lastPhase = p;
      post({ type: "phase", id: msgId, text: p });
    }
  };

  for await (const e of client.agentRun(req, signal)) {
    if (e.type === "run") {
      sessionId = e.session_id;
      if (e.run_id) onRunId(e.run_id);
      continue;
    }
    if (e.type === "token") tokens++;
    if (e.type === "status" && typeof e.data?.context_pressure === "number" && Number.isFinite(e.data.context_pressure)) {
      const it = e.data.iteration, max = e.data.max_iterations;
      context = {
        percent: Math.round(Math.max(0, e.data.context_pressure as number) * 100),
        step: typeof it === "number" && typeof max === "number" ? `${it}/${max}` : undefined,
        source: "agent",
      };
      post({ type: "contextUse", context });
    }
    if (e.type === "answer_token") {
      if (!answering) {
        answering = true;
        phase(`${who(e)}writing the answer…`);
      }
      live += e.text ?? "";
      show();
      continue;
    }
    if (e.type === "llm_request") {
      answering = false;
      if (live) {
        live = ""; // a new model call: an answer that was not delivered is dropped
        show();
      }
    }
    const ph = PHASE[e.type];
    if (ph && !(answering && e.type === "token")) phase(ph(e, task));

    if (e.type === "message" && e.data?.narration) {
      // Said alongside a tool call ("Reading the config…"): progress, not part of the answer.
      live = "";
      show();
      const label = firstLine(e.text);
      if (label) {
        task = label.replace(/[.…:]+$/, "");
        phase(`${who(e)}${task}…`);
        const step = { ok: true, label: `${who(e)}${label}` };
        steps.push(step);
        post({ type: "step", id: msgId, step });
      }
    } else if (e.type === "message" || e.type === "question") {
      addText(e.text ?? "");
    } else if (STEP_TYPES.has(e.type)) {
      const label = stepLabel(e);
      if (label) {
        const step = { ok: e.type !== "error" && !FAILED.has(resultStatus(e)), label };
        steps.push(step);
        post({ type: "step", id: msgId, step });
      }
    } else if (e.type === "permission") {
      post({
        type: "permission",
        id: msgId,
        requestId: e.request_id,
        tool: e.tool,
        preview: Array.isArray(e.preview) ? e.preview : [],
        needsTotp: !!e.needs_totp,
      });
    } else if (e.type === "permission_answered") {
      post({ type: "permissionAnswered", requestId: e.request_id, decision: (e.data as { decision?: string })?.decision });
    } else if (e.type === "done") {
      reason = e.reason;
      if (!text && e.message) addText(e.message);
      if (reason === "awaiting_user") post({ type: "phase", id: msgId, text: "Jarvis is waiting for your answer — reply to continue." });
      break;
    }
  }
  return { text, steps, sessionId, reason, stats: { ms: Date.now() - started, tokens }, context };
}

function stepLabel(e: AgentEvent): string {
  const t = firstLine(e.text);
  switch (e.type) {
    case "tool_result": {
      const status = resultStatus(e);
      const note = status && status !== "SUCCESS" ? ` (${status.toLowerCase().replace(/_/g, " ")})` : "";
      return `${who(e)}⚙ ${toolText(e) || t || "tool"}${note}`;
    }
    case "error":
      return `${who(e)}✗ ${t || "error"}`;
    case "header":
      return t ? `— ${t}` : "";
    default:
      return t ? `${who(e)}${t}` : "";
  }
}
