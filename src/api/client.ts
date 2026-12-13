// Minimal client for the Jarvis Brain Server (`ai server`).
// Only the routes open to trusted networks are used here, so no pairing is needed.

export interface Health {
  status: string;
  model: string;
  loaded: boolean;
  available: string[];
  relay: string | null;
  api_level?: number;
  /** Every loaded model, most recently used first (API level 12; older servers: `model` only). */
  models?: string[];
  /** How many models the server keeps loaded at once (0 = as many as fit; API level 12). */
  max_loaded_models?: number;
}

/** The models a Brain Server has loaded, most recently used first (one at most before API level 12). */
export function loadedModels(health: Health): string[] {
  if (!health.loaded) return [];
  if (Array.isArray(health.models)) return health.models.filter((m) => typeof m === "string" && m);
  return health.model ? [health.model] : [];
}

/** "big, small (up to 2 at once)" for tooltips; "no model loaded" when none is. */
export function loadedModelsText(health: Health): string {
  const models = loadedModels(health);
  if (!models.length) return "no model loaded";
  const limit = health.max_loaded_models;
  const suffix = typeof limit === "number" ? (limit > 0 ? ` (up to ${limit} at once)` : " (as many as fit)") : "";
  return models.join(", ") + suffix;
}

export interface ModelConfig {
  key: string;
  model_name?: string;
  model_type?: string;
  loadable: boolean;
  vision?: boolean;
  n_ctx?: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** Image data URLs; the server only looks at the images of the last message. */
  images?: string[];
}

export interface PromptInfo {
  name: string;
  path: string;
}

export interface Stats {
  active: boolean;
  model: string;
  prompt_tokens: number;
  output_tokens: number;
  total_tokens: number;
  window: number;
  usage_percent: number;
}

export interface SessionRef {
  folder: string;
  id: string;
  title?: string;
}

export interface SessionInfo {
  session_id: string;
  session_folder: string | null;
  session_title: string | null;
  last_updated: string | null;
  filename: string; // "<folder>/<id>", what GET /api/v1/sessions/{filename} takes
}

export interface SessionContent {
  session_id?: string;
  session_title?: string;
  session_folder?: string;
  last_updated?: string;
  model?: string;
  system_prompt?: string | null;
  messages: Array<{ role: string; content: string; images?: string[] }>;
}

export interface ChatOptions {
  model?: string;
  /** The server session the turn is saved in (without one it goes to the server's default session). */
  session?: SessionRef;
  /** Sent as `system_prompt_content`: the server drops `system` messages and uses this instead. */
  systemPrompt?: string;
  signal?: AbortSignal;
  onToken: (text: string) => void;
}

export class JarvisApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "JarvisApiError";
  }
}

export interface PairedDevice {
  device_id: string;
  name: string;
  expires_at: number;
  token?: string;
}

export interface Pipeline {
  name: string;
  title?: string;
  description?: string;
  /** Slash command that switches to this pipeline ("/plan"); servers before ai v3.31 don't send it. */
  command?: string | null;
}

export interface AgentRunRequest {
  prompt: string;
  pipeline?: string;
  model?: string;
  session_id?: string;
  cwd?: string;
  on_busy?: "wait" | "fail" | "force";
  /** Extra instructions appended to every agent's system prompt (server API level 5). */
  system_prompt?: string;
  /** "compact": compress the context of `session_id` and consolidate memory (API level 7). */
  action?: "run" | "compact";
}

/** One event of an agent run (SSE). Every event has a `seq`. */
export interface AgentEvent {
  type: string; // run, token, answer_token, message, status, thought, llm_request, tool_call, tool_result, info, error, question, header, permission, permission_answered, done
  seq?: number;
  agent?: string | null;
  text?: string;
  data?: Record<string, unknown>;
  run_id?: string;
  session_id?: string;
  request_id?: string;
  tool?: string;
  params?: unknown;
  preview?: string[];
  needs_totp?: boolean;
  reason?: string;
  message?: string;
}

export class JarvisClient {
  /**
   * @param clientId sent as the `jarvis_client` cookie, like the web UI: the server tags the sessions
   *   this client creates with it, and (unpaired) lists only those.
   * @param token device token from pairing, sent as Bearer: unlocks agents, knowledge and all sessions.
   */
  constructor(
    private readonly baseUrl: string,
    private readonly clientId?: string,
    private readonly token?: string,
  ) {}

  get paired(): boolean {
    return !!this.token;
  }

  private url(path: string): string {
    return this.baseUrl.replace(/\/+$/, "") + path;
  }

  private async request(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
    const signals: AbortSignal[] = [];
    if (init.signal) signals.push(init.signal);
    if (timeoutMs) signals.push(AbortSignal.timeout(timeoutMs));
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];

    const headers = new Headers(init.headers);
    if (this.clientId) headers.set("Cookie", `jarvis_client=${this.clientId}`);
    headers.set("X-Jarvis-Client", "vscode");
    if (this.token) headers.set("Authorization", `Bearer ${this.token}`);

    let res: Response;
    try {
      res = await fetch(this.url(path), { ...init, headers, signal });
    } catch (err) {
      if ((err as Error).name === "AbortError" && init.signal?.aborted) throw err;
      throw new JarvisApiError(
        `Brain Server unreachable at ${this.baseUrl}. Is \`ai server\` running? (${(err as Error).message})`,
      );
    }
    if (!res.ok) {
      throw new JarvisApiError(await errorDetail(res), res.status);
    }
    return res;
  }

  async health(): Promise<Health> {
    const res = await this.request("/api/health", {}, 5000);
    return (await res.json()) as Health;
  }

  /**
   * Health of the server that runs inference: on a relay, /api/health reports "JARVIS" (no local
   * model), so ask the Brain Server it relays to for the model that is really loaded.
   */
  async brainHealth(): Promise<Health> {
    const health = await this.health();
    if (!health.relay) return health;
    try {
      return { ...(await new JarvisClient(health.relay).health()), relay: health.relay };
    } catch {
      return health;
    }
  }

  // ---------------------------------------------------------------- pairing

  async pairStart(deviceName: string): Promise<{ pairing_id: string; expires_in: number }> {
    const res = await this.request("/api/v1/auth/pair/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_name: deviceName }),
    }, 10000);
    return (await res.json()) as { pairing_id: string; expires_in: number };
  }

  async pairFinish(pairingId: string, code: string): Promise<PairedDevice> {
    const res = await this.request("/api/v1/auth/pair/finish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairing_id: pairingId, code: code.replace(/\D/g, ""), return_token: true }),
    }, 10000);
    return (await res.json()) as PairedDevice;
  }

  async me(): Promise<PairedDevice> {
    const res = await this.request("/api/v1/auth/me", {}, 5000);
    return (await res.json()) as PairedDevice;
  }

  async logout(): Promise<void> {
    await this.request("/api/v1/auth/logout", { method: "POST" }, 5000);
  }

  async revokeDevice(deviceId: string): Promise<void> {
    await this.request(`/api/v1/auth/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" }, 5000);
  }

  // ---------------------------------------------------------------- agents

  async pipelines(): Promise<Pipeline[]> {
    const res = await this.request("/api/v1/agent/pipelines", {}, 10000);
    return (await res.json()) as Pipeline[];
  }

  /** Starts an agent run and yields its events until `done`. Closing the stream does not stop the run. */
  async *agentRun(body: AgentRunRequest, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const res = await this.request("/api/v1/agent/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.body) throw new JarvisApiError("Empty response from the Brain Server.");
    for await (const data of sseData(res.body)) {
      if (data === "[DONE]") return;
      try {
        yield JSON.parse(data) as AgentEvent;
      } catch {
        /* not an event */
      }
    }
  }

  async answerPermission(runId: string, requestId: string, decision: "yes" | "no" | "always"): Promise<void> {
    await this.request(`/api/v1/agent/runs/${encodeURIComponent(runId)}/permission`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: requestId, decision }),
    }, 10000);
  }

  async cancelRun(runId: string): Promise<void> {
    await this.request(`/api/v1/agent/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" }, 10000);
  }

  /** Model configs of the server; `folder` lists only those under it ("agents"). */
  async modelConfigs(folder?: string): Promise<ModelConfig[]> {
    const query = folder ? `?folder=${encodeURIComponent(folder)}` : "";
    const res = await this.request(`/api/v1/model-configs${query}`, {}, 10000);
    return (await res.json()) as ModelConfig[];
  }

  async prompts(): Promise<PromptInfo[]> {
    const res = await this.request("/api/v1/prompts", {}, 10000);
    const body = (await res.json()) as { prompts?: PromptInfo[] } | PromptInfo[];
    return Array.isArray(body) ? body : body.prompts ?? [];
  }

  /** The text of one of the server's prompts, e.g. "system-prompt/task". */
  async prompt(path: string): Promise<string> {
    const res = await this.request(`/api/v1/prompts/${path.split("/").map(encodeURIComponent).join("/")}`, {}, 10000);
    const body = (await res.json()) as unknown;
    if (typeof body === "string") return body;
    const obj = body as { content?: string };
    return obj.content ?? "";
  }

  /** Sessions this client can see (unpaired: the ones it created). */
  async sessions(): Promise<SessionInfo[]> {
    const res = await this.request("/api/v1/sessions", {}, 10000);
    const body = (await res.json()) as { sessions?: SessionInfo[] };
    return body.sessions ?? [];
  }

  async session(filename: string): Promise<SessionContent> {
    const res = await this.request(`/api/v1/sessions/${filename.split("/").map(encodeURIComponent).join("/")}`, {}, 10000);
    return (await res.json()) as SessionContent;
  }

  async stats(): Promise<Stats> {
    const res = await this.request("/api/v1/stats", {}, 5000);
    return (await res.json()) as Stats;
  }

  /** Streams a chat completion; resolves with the full reply when the server sends [DONE]. */
  async chatStream(messages: ChatMessage[], opts: ChatOptions): Promise<string> {
    const body: Record<string, unknown> = { messages, stream: true };
    if (opts.model) body.model = opts.model;
    if (opts.systemPrompt) body.system_prompt_content = opts.systemPrompt;
    if (opts.session) {
      body.session_folder = opts.session.folder;
      body.session_id = opts.session.id;
      if (opts.session.title) body.session_title = opts.session.title;
    }

    const res = await this.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    if (!res.body) throw new JarvisApiError("Empty response from the Brain Server.");

    let full = "";
    for await (const data of sseData(res.body)) {
      if (data === "[DONE]") break;
      let payload: any;
      try {
        payload = JSON.parse(data);
      } catch {
        continue;
      }
      if (payload.error) throw new JarvisApiError(String(payload.error));
      const text: string | undefined = payload.choices?.[0]?.delta?.content;
      if (text) {
        full += text;
        opts.onToken(text);
      }
    }
    return full;
  }
}

/** Yields the `data:` payload of each Server-Sent Event (comments like `: ping` are skipped). */
export async function* sseData(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep: number;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const event = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) yield data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function errorDetail(res: Response): Promise<string> {
  let detail = `${res.status} ${res.statusText}`;
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (body?.detail) detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
  } catch {
    /* not JSON */
  }
  if (res.status === 401) detail += " — pair this device first (Jarvis: Pair Device).";
  if (res.status === 403 && !/X-Jarvis-Client/.test(detail)) detail += " — is this machine in the server's SERVER_TRUSTED_NETWORKS?";
  if (res.status === 409) detail += " — the server is busy (an agent run or another model).";
  return `Brain Server error: ${detail}`;
}
