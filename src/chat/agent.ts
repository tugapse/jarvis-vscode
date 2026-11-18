import { AgentEvent, AgentRunRequest, JarvisClient } from "../api/client";

type Post = (msg: unknown) => void;

export interface AgentStep {
  ok: boolean;
  label: string;
}

export interface AgentTurnResult {
  text: string;
  steps: AgentStep[];
  sessionId?: string;
  reason?: string;
  stats: { ms: number; tokens: number };
}

const STEP_TYPES = new Set(["tool_call", "tool_result", "info", "error", "header"]);
const PHASE: Record<string, (e: AgentEvent) => string> = {
  llm_request: (e) => `${who(e)}thinking…`,
  thought: (e) => `${who(e)}thinking…`,
  token: (e) => `${who(e)}writing…`,
  tool_call: (e) => `${who(e)}running ${firstLine(e.text) || "a tool"}…`,
  tool_result: (e) => `${who(e)}reading the tool result…`,
  status: (e) => `${who(e)}${firstLine(e.text) || "working"}`,
  permission: (e) => `Waiting for your approval: ${e.tool}`,
};

function who(e: AgentEvent): string {
  return e.agent ? `${e.agent}: ` : "";
}

function firstLine(text?: string): string {
  return (text ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 100) ?? "";
}

/**
 * Runs one agent turn (POST /api/v1/agent/runs) and mirrors its events into the chat message
 * `msgId`: the agent's messages become the reply text, tool calls and results become steps,
 * permission requests become cards with Yes / No / Always.
 *
 * Raw model tokens are not shown as the reply (agents stream their XML tool calls too); they only
 * drive the live phase line. The reply is built from `message` / `question` events.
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
  let text = "";
  let tokens = 0;
  let sessionId: string | undefined;
  let reason: string | undefined;
  let lastPhase = "";

  const addText = (t: string) => {
    const clean = t.trim();
    if (!clean || text.includes(clean)) return;
    const piece = (text ? "\n\n" : "") + clean;
    text += piece;
    post({ type: "token", text: piece });
  };
  const phase = (p: string) => {
    if (p && p !== lastPhase) {
      lastPhase = p;
      post({ type: "agentPhase", id: msgId, text: p });
    }
  };

  for await (const e of client.agentRun(req, signal)) {
    if (e.type === "run") {
      sessionId = e.session_id;
      if (e.run_id) onRunId(e.run_id);
      continue;
    }
    if (e.type === "token") tokens++;
    const ph = PHASE[e.type];
    if (ph) phase(ph(e));

    if (e.type === "message" || e.type === "question") {
      addText(e.text ?? "");
    } else if (STEP_TYPES.has(e.type)) {
      const label = stepLabel(e);
      if (label) {
        const step = { ok: e.type !== "error", label };
        steps.push(step);
        post({ type: "agentStep", id: msgId, step });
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
      if (reason === "awaiting_user") post({ type: "agentPhase", id: msgId, text: "Jarvis is waiting for your answer — reply to continue." });
      break;
    }
  }
  return { text, steps, sessionId, reason, stats: { ms: Date.now() - started, tokens } };
}

function stepLabel(e: AgentEvent): string {
  const t = firstLine(e.text);
  switch (e.type) {
    case "tool_call":
      return `${who(e)}→ ${t || "tool"}`;
    case "tool_result":
      return `${who(e)}← ${t || "result"}`;
    case "error":
      return `${who(e)}✗ ${t || "error"}`;
    case "header":
      return t ? `— ${t}` : "";
    default:
      return t ? `${who(e)}${t}` : "";
  }
}
