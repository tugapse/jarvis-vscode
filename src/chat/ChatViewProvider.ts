import * as os from "os";
import * as vscode from "vscode";
import { ChatMessage, Health, JarvisApiError, JarvisClient, SessionInfo, SessionRef, loadedModels } from "../api/client";
import { generateCommitMessage } from "../commit";
import { ContextMode, EditorContext, contextFor, contextLabels } from "../context";
import { EditProposals, EditTarget } from "../edits";
import { AssistantItem, ContextInfo, Conversation, ConversationStore, SESSION_FOLDER, Step, TASKS_SESSION, conversationFromSession, newConversationId, titleFrom } from "../history";
import { parseToolCalls, runTools, toolResultsMessage } from "../tools";
import { runAgentTurn } from "./agent";
import { CodeApplier } from "./apply";
import { AGENT_EDIT_NOTE, BASE_PROMPT, CHAT_EDIT_NOTE, DEFAULT_SYSTEM_PROMPT, EDIT_COMMANDS, RULES, SLASH_PROMPTS, TOOLS_REMINDER } from "./prompts";

type FromWebview =
  | { type: "ready" }
  | { type: "send"; text: string; contextMode: ContextMode; images?: string[]; mode?: "chat" | "agent" }
  | { type: "leavePipeline" }
  | { type: "permission"; requestId: string; decision: "yes" | "no" | "always" }
  | { type: "pair" }
  | { type: "stop" }
  | { type: "newChat" }
  | { type: "history" }
  | { type: "regenerate" }
  | { type: "setModel"; model: string }
  | { type: "setPersona"; persona: string }
  | { type: "refreshModels" }
  | { type: "apply"; msgId: number; block: number; info: string; code: string }
  | { type: "insert"; msgId: number; block: number; code: string }
  | { type: "applyAll"; msgId: number; blocks: { block: number; info: string; code: string }[] };

const MAX_TOOL_ROUNDS = 8;
/** Models folder the model list shows: replies come from agent runs. */
const AGENT_MODELS_FOLDER = "agents";
/** Pipeline shortcuts for servers that don't list `command` yet (before ai v3.31), as in the TUI. */
const BUILTIN_COMMANDS = new Set(["/new", "/clear", "/commit", "/compact"]);
/** Server API level that compacts sessions (agent runs with `action: "compact"`, ai v3.31). */
const COMPACT_API_LEVEL = 7;
const DEFAULT_PIPELINE_COMMANDS: Record<string, string> = { plan: "/plan", knowledge: "/knowledge" };

interface PipelineCommand {
  cmd: string;
  name: string;
  desc: string;
}
/** Server API level that has the chat pipeline, `system_prompt` and `answer_token` events. */
const AGENT_CHAT_API_LEVEL = 5;
/** From this API level (ai v3.30) agent runs go side by side; a 409 is the run limit, a model swap or this session busy. */
const CONCURRENT_RUNS_API_LEVEL = 6;
const CHAT_PIPELINE = "chat";

const svg = (path: string) =>
  `<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICON = {
  file: svg('<path d="M9 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5z"/><path d="M9 1.5v4h4"/>'),
  persona: svg('<circle cx="8" cy="5.5" r="2.5"/><path d="M3 14c.6-2.6 2.6-4 5-4s4.4 1.4 5 4"/>'),
  send: svg('<path d="M2 8h10M8 3.5 12.5 8 8 12.5"/>'),
  stop: '<svg class="ico" viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/></svg>',
  mode: svg('<path d="M2.5 4.5h6M2.5 8h11M2.5 11.5h8"/>'),
  pipeline: svg('<circle cx="3.5" cy="8" r="1.5"/><circle cx="12.5" cy="4" r="1.5"/><circle cx="12.5" cy="12" r="1.5"/><path d="M5 8h3l3-3.5M8 8l3 3.5"/>'),
};

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "jarvis.chatView";

  private view?: vscode.WebviewView;
  private ready = false;
  private queue: Array<() => void> = [];
  private abort?: AbortController;
  private msgCounter = 0;
  /** Edit targets of the context sent with each reply (by assistant message id). */
  private turnTargets = new Map<number, EditTarget[]>();
  private readonly applier: CodeApplier;

  // The conversation: what the model sees, what the chat shows, and where the last prompt starts.
  private conv: Conversation = this.emptyConversation();
  private lastPromptIndex = -1;
  private lastTargets: EditTarget[] = [];

  // Server info.
  private loadedModel: string | null = null;
  /** Every model the Brain has loaded (several from API level 12); a pick among them starts warm. */
  private loadedModelList: string[] = [];
  private runId?: string;
  /** The next request makes the Brain load a model (none loaded, or a different one picked). */
  private coldStart = false;
  /** API level of the server the extension talks to (a relay runs agents itself). */
  private apiLevel = 0;
  /** Why the chat agent can't be used with this server/workspace, once a run told us (until reload). */
  private agentChatBlocked?: string;
  private visionModels = new Set<string>();
  private personaCache = new Map<string, string>();
  /** Slash commands of the server's pipelines (/plan → plan), refreshed with the pairing state. */
  private pipelineCommands = new Map<string, PipelineCommand>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getClient: () => JarvisClient,
    proposals: EditProposals,
    private readonly store: ConversationStore,
  ) {
    this.applier = new CodeApplier(proposals, (m) => this.post(m), (id) => this.turnTargets.get(id) ?? []);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media"), vscode.Uri.joinPath(this.extensionUri, "dist")],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((msg: FromWebview) => this.onMessage(msg));
    view.onDidDispose(() => {
      this.view = undefined;
      this.ready = false;
    });
  }

  /** Opens the panel and sends a prompt, with an optional editor context attached. */
  async ask(prompt: string, context: EditorContext | null): Promise<void> {
    await vscode.commands.executeCommand(`${ChatViewProvider.viewId}.focus`);
    this.whenReady(() => void this.send(prompt, context));
  }

  newChat(): void {
    this.abort?.abort();
    this.conv = this.emptyConversation();
    this.turnTargets.clear();
    this.lastPromptIndex = -1;
    this.post({ type: "cleared" });
    this.post({ type: "pipeline", name: null });
    this.post({ type: "contextUse", context: null });
  }

  /** Keeps the conversation's context use for the bar above the input (undefined: not known). */
  private setContext(context: ContextInfo | undefined): void {
    this.conv.context = context;
    this.post({ type: "contextUse", context: context ?? null });
  }

  /** After a local chat reply: the loaded model's prompt tokens over its window (GET /api/v1/stats). */
  private async localChatContext(): Promise<void> {
    const conv = this.conv;
    try {
      const s = await this.getClient().stats();
      if (!s.active || !s.window || conv !== this.conv) return;
      this.setContext({ percent: Math.round(s.usage_percent), tokens: s.prompt_tokens, window: s.window, source: "chat" });
      void this.store.save(conv);
    } catch {
      // the bar keeps what it had
    }
  }

  /** Switches the conversation to a pipeline (its slash command) or back (undefined), with a new session. */
  private setPipeline(name: string | undefined): void {
    if (this.conv.pipeline !== name) this.conv.pipelineSession = undefined;
    this.conv.pipeline = name;
    void this.store.save(this.conv);
    const p = name ? [...this.pipelineCommands.values()].find((c) => c.name === name) : undefined;
    this.post({ type: "pipeline", name: name ?? null, title: p?.desc, cmd: p?.cmd });
  }

  /** Tells the webview whether the server is up (from the status bar health check). */
  setStatus(online: boolean, model?: string): void {
    if (online && model) this.loadedModel = model;
    this.post({ type: "status", online, model });
  }

  /** Sends the labels of what each context mode would attach (called on editor/selection changes). */
  pushContext(): void {
    this.post({ type: "context", ...contextLabels() });
  }

  /** Sessions: the ones on the Jarvis server (created by this extension) merged with local copies. */
  async showHistory(): Promise<void> {
    type Item = vscode.QuickPickItem & { id?: string; action?: "clearLocal" };
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = "Jarvis sessions";
    qp.placeholder = "Pick a session to continue";
    qp.matchOnDetail = true;
    qp.busy = true;
    qp.show();

    let server: SessionInfo[] = [];
    let offline = false;
    try {
      server = (await this.getClient().sessions()).filter((s) => s.session_folder === SESSION_FOLDER);
    } catch {
      offline = true;
    }
    const removeLocal: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon("trash"),
      tooltip: "Delete the local copy (deleting on the server needs a paired device)",
    };
    const build = (): Item[] => {
      const local = new Map(this.store.list().map((c) => [c.id, c]));
      const remote = new Map(server.map((s) => [s.session_id, s]));
      const ids = [...new Set([...local.keys(), ...remote.keys()])];
      const when = (id: string) => {
        const l = local.get(id)?.updated ?? 0;
        const r = Date.parse(remote.get(id)?.last_updated ?? "") || 0;
        return Math.max(l, r);
      };
      ids.sort((a, b) => when(b) - when(a));
      const items: Item[] = ids.map((id) => {
        const l = local.get(id);
        const r = remote.get(id);
        const where = r && l ? "$(cloud) server + this workspace" : r ? "$(cloud) server" : offline ? "$(device-desktop) this workspace (server offline)" : "$(device-desktop) only in this workspace";
        const count = l ? `${l.transcript.filter((t) => t.role === "user").length} messages · ` : "";
        return {
          label: (id === this.conv.id ? "$(comment-discussion) " : "") + (l?.title || r?.session_title || id),
          description: new Date(when(id)).toLocaleString(),
          detail: count + where,
          id,
          buttons: l ? [removeLocal] : [],
        };
      });
      if (this.store.list().length) items.push({ label: "$(clear-all) Delete all local copies", action: "clearLocal" });
      return items;
    };
    qp.items = build();
    qp.busy = false;
    if (!qp.items.length) qp.placeholder = "No sessions yet — start a chat and it is saved on the Jarvis server";

    qp.onDidTriggerItemButton(async (e) => {
      if (e.item.id) await this.store.remove(e.item.id);
      qp.items = build();
    });
    qp.onDidAccept(async () => {
      const item = qp.selectedItems[0];
      qp.hide();
      if (item?.action === "clearLocal") {
        const ok = await vscode.window.showWarningMessage(
          "Delete the local copies of all Jarvis sessions of this workspace? The server keeps its copies.",
          { modal: true },
          "Delete",
        );
        if (ok) await this.store.clear();
      } else if (item?.id) {
        await this.restore(item.id);
      }
    });
    qp.onDidHide(() => qp.dispose());
  }

  /** Continues a session: the local copy if there is one, else rebuilt from the server. */
  private async restore(id: string): Promise<void> {
    let conv = this.store.get(id);
    if (!conv) {
      try {
        const content = await this.getClient().session(`${SESSION_FOLDER}/${id}`);
        conv = conversationFromSession(id, content, TOOLS_REMINDER);
        await this.store.save(conv);
      } catch (err) {
        this.post({ type: "error", message: `Could not load the session: ${(err as Error).message}` });
        return;
      }
    }
    this.abort?.abort();
    this.conv = { ...conv, history: [...conv.history], transcript: [...conv.transcript] };
    this.turnTargets.clear();
    this.lastPromptIndex = this.conv.history.map((m) => m.role).lastIndexOf("user");
    // Tool results are user messages too: the regenerate point is the last real prompt.
    while (this.lastPromptIndex > 0 && this.conv.history[this.lastPromptIndex].content.startsWith("Tool results")) {
      this.lastPromptIndex = this.conv.history.slice(0, this.lastPromptIndex).map((m) => m.role).lastIndexOf("user");
    }
    this.lastTargets = [];
    this.msgCounter = Math.max(this.msgCounter, ...this.conv.transcript.map((t) => (t.role === "assistant" ? t.id ?? 0 : 0)));
    await vscode.commands.executeCommand(`${ChatViewProvider.viewId}.focus`);
    this.whenReady(() => {
      this.post({ type: "restore", items: this.conv.transcript });
      this.post({ type: "pipeline", name: this.conv.pipeline ?? null });
      this.post({ type: "contextUse", context: this.conv.context ?? null });
    });
  }

  private session(): SessionRef {
    return { folder: SESSION_FOLDER, id: this.conv.id, title: this.conv.title };
  }

  private emptyConversation(): Conversation {
    return { id: newConversationId(), title: "New chat", updated: Date.now(), history: [], transcript: [] };
  }

  private whenReady(fn: () => void): void {
    if (this.ready) fn();
    else this.queue.push(fn);
  }

  private post(msg: unknown): void {
    if (this.view && this.ready) void this.view.webview.postMessage(msg);
  }

  private config<T>(key: string, fallback: T): T {
    return vscode.workspace.getConfiguration("jarvis").get<T>(key, fallback);
  }

  private async onMessage(msg: FromWebview): Promise<void> {
    switch (msg.type) {
      case "ready":
        this.ready = true;
        this.pushContext();
        if (this.conv.transcript.length) this.post({ type: "restore", items: this.conv.transcript });
        this.post({ type: "pipeline", name: this.conv.pipeline ?? null });
        this.post({ type: "contextUse", context: this.conv.context ?? null });
        void this.loadModels();
        void this.loadPersonas();
        void this.refreshAuth();
        this.queue.splice(0).forEach((fn) => fn());
        break;
      case "send":
        if (this.conv.pipeline && !msg.text.startsWith("/")) await this.runAgent(msg.text, contextFor(msg.contextMode), this.conv.pipeline);
        else await this.onSend(msg.text, msg.contextMode, msg.images ?? [], msg.mode ?? "chat");
        break;
      case "stop":
        this.abort?.abort();
        if (this.runId) {
          const id = this.runId;
          this.getClient().cancelRun(id).catch(() => undefined);
        }
        break;
      case "leavePipeline":
        this.setPipeline(undefined);
        break;
      case "permission":
        if (this.runId) {
          try {
            await this.getClient().answerPermission(this.runId, msg.requestId, msg.decision);
            // Not every server echoes permission_answered: close the card as soon as the answer is in.
            this.post({ type: "permissionAnswered", requestId: msg.requestId, decision: msg.decision });
          } catch (err) {
            this.post({ type: "error", message: `Could not answer the permission: ${(err as Error).message}` });
          }
        }
        break;
      case "pair":
        await vscode.commands.executeCommand("jarvis.pair");
        break;
      case "newChat":
        this.newChat();
        break;
      case "history":
        await this.showHistory();
        break;
      case "regenerate":
        await this.regenerate();
        break;
      case "setModel":
        await vscode.workspace.getConfiguration("jarvis").update("model", msg.model, vscode.ConfigurationTarget.Global);
        this.post({ type: "vision", enabled: this.hasVision(msg.model) });
        break;
      case "setPersona":
        await vscode.workspace.getConfiguration("jarvis").update("persona", msg.persona, vscode.ConfigurationTarget.Global);
        break;
      case "refreshModels":
        this.personaCache.clear();
        await Promise.all([this.loadModels(), this.loadPersonas()]);
        break;
      case "apply":
        await this.applier.apply(msg.msgId, msg.block, msg.info, msg.code);
        break;
      case "insert":
        await this.applier.insert(msg.msgId, msg.block, msg.code);
        break;
      case "applyAll":
        await this.applier.applyAll(msg.msgId, msg.blocks);
        break;
    }
  }

  // ---------------------------------------------------------------- server info

  private hasVision(model: string): boolean {
    return this.visionModels.has(model || this.loadedModel || "");
  }

  /** The Brain's most recently used model and every model it keeps loaded. */
  private rememberLoaded(health: Health): void {
    this.loadedModelList = loadedModels(health);
    this.loadedModel = this.loadedModelList[0] ?? null;
  }

  private async loadModels(): Promise<void> {
    const selected = this.config("model", "");
    try {
      const client = this.getClient();
      // Only the agent models: chat and agent replies all go through agent runs.
      const [models, health] = await Promise.all([client.modelConfigs(AGENT_MODELS_FOLDER), client.brainHealth()]);
      this.rememberLoaded(health);
      const loadable = models.filter((m) => m.loadable);
      this.visionModels = new Set(loadable.filter((m) => m.vision).map((m) => m.key));
      this.post({
        type: "models",
        models: loadable.map((m) => m.key),
        vision: [...this.visionModels],
        selected,
        selectedVision: this.hasVision(selected),
        loaded: this.loadedModel,
        loadedModels: this.loadedModelList,
      });
    } catch (err) {
      this.post({ type: "models", models: [], selected, loaded: null, error: (err as Error).message });
    }
  }

  private async loadPersonas(): Promise<void> {
    const selected = this.config("persona", "");
    const items = [{ value: "", label: "Jarvis · coding" }];
    try {
      const prompts = await this.getClient().prompts();
      for (const p of prompts) {
        if (!p.path.startsWith("system-prompt/") || p.path === "system-prompt/task") continue;
        items.push({ value: p.path, label: p.path.replace(/^system-prompt\//, "") });
      }
    } catch {
      /* server offline: only the built-in persona */
    }
    if (selected && !items.some((i) => i.value === selected)) items.push({ value: selected, label: `${selected} (offline)` });
    this.post({ type: "personas", items, selected });
  }

  /**
   * The model to request: the user's pick, else the model the server has loaded. Never leave it
   * empty: the server reads "no model" as the "default" config and swaps to it, reloading the
   * weights even when they are the same as the loaded ones.
   */
  private async effectiveModel(): Promise<string | undefined> {
    const picked = this.config("model", "");
    // Asked on every turn: the Brain may unload its model when idle (health then says "JARVIS",
    // loaded=false). Never send that name: without a model the Brain loads its default config.
    try {
      this.rememberLoaded(await this.getClient().brainHealth());
    } catch {
      /* offline: keep the last known model; the request will report the error */
    }
    this.coldStart = !this.loadedModel || (!!picked && !this.loadedModelList.includes(picked));
    return picked || this.loadedModel || undefined;
  }

  /** The text of the chosen persona (a server system prompt), or "" for the built-in one. */
  private async personaText(): Promise<string> {
    const persona = this.config("persona", "");
    if (!persona) return "";
    let text = this.personaCache.get(persona);
    if (text === undefined) {
      try {
        text = await this.getClient().prompt(persona);
      } catch {
        text = "";
      }
      this.personaCache.set(persona, text);
    }
    return text.trim();
  }

  /** The system prompt for the chosen persona, always with the tool and edit rules. */
  private async systemPrompt(): Promise<string> {
    const text = await this.personaText();
    return text ? `${text}\n\n## Working inside VS Code\n${BASE_PROMPT}\n\n${RULES}` : DEFAULT_SYSTEM_PROMPT;
  }

  // ---------------------------------------------------------------- sending

  private async onSend(text: string, mode: ContextMode, images: string[], engine: "chat" | "agent" = "chat"): Promise<void> {
    const slash = text.match(/^(\/\w+)\b\s*([\s\S]*)$/);
    if (slash) {
      const [, cmd, rest] = slash;
      if (cmd === "/new" || cmd === "/clear") return this.newChat();
      if (cmd === "/commit") return this.commit();
      if (cmd === "/compact") return this.compact(engine);
      const pipeline = this.pipelineCommands.get(cmd);
      if (pipeline) {
        this.setPipeline(pipeline.name);
        if (rest.trim()) await this.runAgent(rest.trim(), contextFor(mode), pipeline.name, text);
        return;
      }
      const template = SLASH_PROMPTS[cmd];
      if (template) {
        // The command follows the mode picked below the input, like any prompt: Agent mode edits
        // the files itself, Chat mode answers with patches to apply.
        const context = contextFor(mode === "none" ? "active" : mode);
        const note = EDIT_COMMANDS.has(cmd) ? ` ${engine === "agent" ? AGENT_EDIT_NOTE : CHAT_EDIT_NOTE}` : "";
        const prompt = `${template}${note}${rest.trim() ? `\n\n${rest.trim()}` : ""}`;
        if (engine === "agent") return this.runAgent(prompt, context, undefined, text);
        return this.send(prompt, context, images, text);
      }
    }
    if (engine === "agent") return this.runAgent(text, contextFor(mode));
    await this.send(text, contextFor(mode), images);
  }

  /** Sends a user prompt; `shown` is what the chat displays (e.g. the slash command as typed). */
  private async send(prompt: string, context: EditorContext | null, images: string[] = [], shown = prompt): Promise<void> {
    if (this.abort) {
      this.post({ type: "error", message: "Jarvis is still answering — stop it first." });
      return;
    }
    if (images.length && !this.hasVision(this.config("model", ""))) {
      this.post({ type: "error", message: "The selected model can't see images; they were not sent." });
      images = [];
    }
    const content = (context ? `${prompt}\n\n${context.text}` : prompt) + TOOLS_REMINDER;
    const message: ChatMessage = { role: "user", content };
    if (images.length) message.images = images;
    this.conv.history.push(message);
    this.lastPromptIndex = this.conv.history.length - 1;
    this.lastTargets = context?.targets ?? [];
    if (!this.conv.transcript.length) this.conv.title = titleFrom(shown);
    this.conv.transcript.push({ role: "user", text: shown, contextLabel: context?.label });
    this.post({ type: "userMessage", text: shown, contextLabel: context?.label, images });
    const blocked = this.agentChatUnavailable(images.length > 0);
    if (blocked === null) await this.runAgentChat(context ? `${prompt}\n\n${context.text}` : prompt);
    else await this.runConversation();
  }

  // ---------------------------------------------------------------- chat through the chat agent

  /**
   * null when Chat mode can go through the server's chat agent, else why not. `jarvis.chatEngine`
   * "local" never uses it; "agents" always tries (and reports errors instead of falling back).
   */
  /**
   * Whether a chat-agent error should send the question to the local chat instead. A 409 does only
   * on servers that run one agent at a time; on newer ones it means the run limit, another model
   * or this conversation's run still going, and the local chat would be refused too while runs go.
   */
  private fallsBackOn(status: number): boolean {
    if (status === 409) return this.apiLevel < CONCURRENT_RUNS_API_LEVEL;
    return [400, 401, 403, 404].includes(status);
  }

  private agentChatUnavailable(hasImages: boolean): string | null {
    const engine = this.config<string>("chatEngine", "auto");
    if (engine === "local") return "local engine selected";
    if (engine === "agents") return null;
    // Agents read files where the server runs: a server on another machine would read its own
    // copy of the path (or none). Use a relay on this machine (ai server --relay …) instead.
    if (!this.serverIsLocal()) return "the server runs on another machine";
    if (!this.getClient().paired && !this.serverIsLoopback()) return "this device is not paired";
    if (this.apiLevel < AGENT_CHAT_API_LEVEL) return `the server is too old (API level ${this.apiLevel})`;
    if (hasImages) return "images are only sent in local chat";
    if (!this.agentCwd()) return "no open folder";
    return this.agentChatBlocked ?? null;
  }

  private serverHost(): string {
    try {
      return new URL(this.config("serverUrl", "http://localhost:9999")).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    } catch {
      return "";
    }
  }

  private serverIsLoopback(): boolean {
    const host = this.serverHost();
    return host === "localhost" || host === "::1" || host.startsWith("127.");
  }

  /** The server runs on this machine (loopback, or this machine's own host name). */
  private serverIsLocal(): boolean {
    const me = os.hostname().toLowerCase().split(".")[0];
    return this.serverIsLoopback() || this.serverHost().split(".")[0] === me;
  }

  /**
   * Chat mode through the server's chat agent (pipeline "chat"): it reads the workspace, the
   * knowledge and the web with the server's tools and answers with patches the user can apply.
   * When the server can't take the run (busy, folder unknown to it, no chat pipeline) the same
   * prompt goes to the local chat instead, unless `jarvis.chatEngine` is "agents".
   */
  private async runAgentChat(prompt: string): Promise<void> {
    const client = this.getClient();
    const strict = this.config<string>("chatEngine", "auto") === "agents";
    const abort = new AbortController();
    this.abort = abort;
    const msgId = ++this.msgCounter;
    this.turnTargets.set(msgId, this.lastTargets);
    const model = await this.effectiveModel();
    const label = `${model ?? this.loadedModel ?? "default"} · chat`;
    this.post({ type: "assistantStart", id: msgId, model: label, agent: true, loading: this.coldStart });
    let fallback: string | undefined;
    try {
      const persona = await this.personaText();
      const result = await runAgentTurn(
        client,
        {
          prompt,
          pipeline: CHAT_PIPELINE,
          model,
          cwd: this.agentCwd(),
          session_id: this.conv.chatSession,
          system_prompt: persona || undefined,
        },
        (m) => this.post(m),
        msgId,
        abort.signal,
        (id) => (this.runId = id),
      );
      if (result.sessionId) this.conv.chatSession = result.sessionId;
      this.setContext(result.context);
      this.conv.history.push({ role: "assistant", content: result.text });
      this.conv.transcript.push({ role: "assistant", text: result.text, model: label, id: msgId, stats: result.stats, steps: result.steps, agent: true });
      const stopped = result.reason === "cancelled";
      this.post({ type: "assistantEnd", stats: result.stats, stopped, note: stopped || result.reason === "awaiting_user" ? undefined : reasonNote(result.reason) });
    } catch (err) {
      const status = err instanceof JarvisApiError ? err.status : undefined;
      if (abort.signal.aborted) {
        this.post({ type: "assistantEnd", stopped: true });
      } else if (!strict && status !== undefined && this.fallsBackOn(status)) {
        // 400: the server can't open this folder; 401/403: not paired; 404: no chat pipeline;
        // 409 (older servers): an agent run is in progress. Only 409 may change soon: stop trying the others.
        if (status !== 409) this.agentChatBlocked = (err as Error).message;
        fallback = (err as Error).message.replace(/^Brain Server error: /, "");
        this.post({ type: "assistantEnd", failed: true });
      } else {
        this.post({ type: "assistantEnd", failed: true });
        this.post({ type: "error", message: `Chat agent: ${(err as Error).message}` });
      }
    } finally {
      this.abort = undefined;
      this.runId = undefined;
      void this.store.save(this.conv);
    }
    if (fallback) {
      await this.runConversation(`Answered without the chat agent (${fallback.slice(0, 120)})`);
    }
  }

  private async regenerate(): Promise<void> {
    if (this.abort || this.lastPromptIndex < 0) return;
    this.conv.history = this.conv.history.slice(0, this.lastPromptIndex + 1);
    const lastUser = this.conv.transcript.map((t) => t.role).lastIndexOf("user");
    this.conv.transcript = this.conv.transcript.slice(0, lastUser + 1);
    this.post({ type: "truncate" });
    await this.runConversation();
  }

  private phase(id: number, text: string): void {
    this.post({ type: "phase", id, text });
  }

  private step(id: number, step: Step): void {
    this.post({ type: "step", id, step });
  }

  /**
   * One reply per prompt: streams the model's answer and, while it calls tools, runs them, shows
   * them as steps of the same reply, sends the results and streams the next round into it.
   */
  private async runConversation(note?: string): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    const msgId = ++this.msgCounter;
    this.turnTargets.set(msgId, this.lastTargets);
    const model = await this.effectiveModel();
    const modelLabel = model ?? this.loadedModel ?? "";
    this.post({ type: "assistantStart", id: msgId, model: modelLabel || "default", loading: this.coldStart });
    const turn: AssistantItem = { role: "assistant", text: "", model: modelLabel, id: msgId, steps: [] };
    const outcome: { stopped?: boolean; failed?: boolean; note?: string } = { note };
    const started = Date.now();
    let tokens = 0;
    try {
      const system = await this.systemPrompt();
      for (let round = 0; ; round++) {
        this.phase(msgId, round ? "Reading the results…" : "Thinking…");
        if (round && turn.text) {
          turn.text += "\n\n";
          this.post({ type: "token", text: "\n\n" });
        }
        let reply = "";
        try {
          await this.getClient().chatStream(this.conv.history, {
            model,
            session: this.session(),
            systemPrompt: system,
            signal: abort.signal,
            onToken: (text) => {
              if (!reply) this.phase(msgId, "Writing…");
              reply += text;
              turn.text += text;
              tokens++;
              this.post({ type: "token", text });
            },
          });
        } catch (err) {
          if (reply) this.conv.history.push({ role: "assistant", content: reply });
          if (abort.signal.aborted) outcome.stopped = true;
          else {
            outcome.failed = true;
            this.post({ type: "error", message: (err as Error).message });
          }
          return;
        }
        this.conv.history.push({ role: "assistant", content: reply });
        const calls = parseToolCalls(reply);
        if (!calls.length) return;
        if (round === MAX_TOOL_ROUNDS) {
          outcome.note = `Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls`;
          return;
        }
        this.phase(msgId, `Running ${calls.map((c) => `${c.name} ${c.arg}`).join(", ").slice(0, 100)}…`);
        const results = await runTools(calls);
        if (abort.signal.aborted) {
          outcome.stopped = true;
          return;
        }
        for (const r of results) {
          const step = { ok: r.ok, label: r.label };
          turn.steps!.push(step);
          this.step(msgId, step);
        }
        this.conv.history.push({ role: "user", content: toolResultsMessage(results) });
      }
    } finally {
      turn.stats = { ms: Date.now() - started, tokens };
      if (turn.text || turn.steps!.length) this.conv.transcript.push(turn);
      this.post({ type: "assistantEnd", stats: turn.stats, ...outcome });
      this.abort = undefined;
      void this.store.save(this.conv);
      void this.localChatContext();
    }
  }

  // ---------------------------------------------------------------- agents (paired devices)

  /** Tells the webview whether this device is paired and which agent pipelines exist. */
  async refreshAuth(): Promise<void> {
    const client = this.getClient();
    this.agentChatBlocked = undefined;
    try {
      this.apiLevel = (await client.health()).api_level ?? 0;
    } catch {
      this.apiLevel = 0;
    }
    if (!client.paired) {
      this.pipelineCommands.clear();
      this.post({ type: "auth", paired: false, commands: [] });
      return;
    }
    try {
      const pipelines = await client.pipelines();
      this.pipelineCommands.clear();
      for (const p of pipelines) {
        const cmd = (p.command === undefined ? DEFAULT_PIPELINE_COMMANDS[p.name] : p.command) ?? "";
        if (!/^\/\w[\w-]*$/.test(cmd) || this.pipelineCommands.has(cmd) || SLASH_PROMPTS[cmd] || BUILTIN_COMMANDS.has(cmd)) continue;
        this.pipelineCommands.set(cmd, { cmd, name: p.name, desc: p.title || p.name });
      }
      this.post({ type: "auth", paired: true, commands: [...this.pipelineCommands.values()] });
    } catch (err) {
      const msg = (err as Error).message;
      this.post({ type: "auth", paired: !/401|403/.test(msg), commands: [], error: msg });
    }
  }

  /** The folder agent runs work in: the workspace folder of the active file, or the first one. */
  private agentCwd(): string | undefined {
    const active = vscode.window.activeTextEditor?.document.uri;
    const folder = (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
    return folder?.uri.scheme === "file" ? folder.uri.fsPath : undefined;
  }

  /** Agent mode: the Jarvis agents work in the workspace (on the server or relay machine). */
  /**
   * `pipeline`: a pipeline the conversation was switched to (/plan), with its own session; without
   * it the server's default pipeline continues the conversation's agent session.
   */
  private async runAgent(prompt: string, context: EditorContext | null, pipeline?: string, shown = prompt): Promise<void> {
    if (this.abort) {
      this.post({ type: "error", message: "Jarvis is still working — stop it first." });
      return;
    }
    const client = this.getClient();
    if (!client.paired) {
      this.post({ type: "needPair" });
      return;
    }
    const cwd = this.agentCwd();
    if (!cwd) {
      this.post({ type: "error", message: "Agent mode needs an open folder: agents work inside it." });
      return;
    }
    const where = context ? `\n\n(The user is looking at ${context.label} in the editor.)` : "";
    if (!this.conv.transcript.length) this.conv.title = titleFrom(shown);
    this.conv.transcript.push({ role: "user", text: shown, contextLabel: context?.label });
    this.post({ type: "userMessage", text: shown, contextLabel: context?.label, agent: true });

    const abort = new AbortController();
    this.abort = abort;
    const msgId = ++this.msgCounter;
    const model = await this.effectiveModel();
    const label = `${model ?? "default"} · ${pipeline ?? "agent"}`;
    this.post({ type: "assistantStart", id: msgId, model: label, agent: true, loading: this.coldStart });
    try {
      const result = await runAgentTurn(
        client,
        { prompt: prompt + where, pipeline, model, cwd, session_id: pipeline ? this.conv.pipelineSession : this.conv.agentSession },
        (m) => this.post(m),
        msgId,
        abort.signal,
        (id) => (this.runId = id),
      );
      if (result.sessionId) {
        if (pipeline) this.conv.pipelineSession = result.sessionId;
        else this.conv.agentSession = result.sessionId;
      }
      this.setContext(result.context);
      this.conv.transcript.push({
        role: "assistant",
        text: result.text,
        model: label,
        id: msgId,
        stats: result.stats,
        steps: result.steps,
        agent: true,
      });
      const stopped = result.reason === "cancelled";
      this.post({ type: "assistantEnd", stats: result.stats, stopped, note: stopped ? undefined : reasonNote(result.reason) });
    } catch (err) {
      if (abort.signal.aborted) {
        this.post({ type: "assistantEnd", stopped: true });
      } else {
        this.post({ type: "assistantEnd", failed: true });
        this.post({ type: "error", message: `Agent: ${(err as Error).message}` });
      }
    } finally {
      this.abort = undefined;
      this.runId = undefined;
      void this.store.save(this.conv);
    }
  }

  // ---------------------------------------------------------------- /compact

  /**
   * /compact, as in the TUI: the server compresses the context of the session this conversation
   * talks to (the active pipeline's, else Chat or Agent mode's) and consolidates long-term memory.
   */
  private async compact(engine: "chat" | "agent"): Promise<void> {
    if (this.abort) {
      this.post({ type: "error", message: "Jarvis is still answering — stop it first." });
      return;
    }
    const pipeline = this.conv.pipeline ?? (engine === "agent" ? undefined : CHAT_PIPELINE);
    const sessionId = this.conv.pipeline ? this.conv.pipelineSession : engine === "agent" ? this.conv.agentSession : this.conv.chatSession;
    const client = this.getClient();
    let problem: string | undefined;
    if (this.apiLevel < COMPACT_API_LEVEL) problem = `Compacting needs ai v3.31 or newer on the server (API level ${this.apiLevel}).`;
    else if (!sessionId) problem = "Nothing to compact yet: this conversation has no session on the server in this mode.";
    else if (!client.paired && !this.serverIsLoopback()) problem = "Compacting needs this VS Code paired with the Jarvis server.";
    this.post({ type: "userMessage", text: "/compact" });
    if (problem) {
      this.post({ type: "error", message: problem });
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    const msgId = ++this.msgCounter;
    const model = await this.effectiveModel();
    const label = `${model ?? "default"} · compact`;
    this.post({ type: "assistantStart", id: msgId, model: label, agent: true, loading: this.coldStart });
    try {
      const result = await runAgentTurn(
        client,
        { prompt: "", action: "compact", pipeline, model, cwd: this.agentCwd(), session_id: sessionId },
        (m) => this.post(m),
        msgId,
        abort.signal,
        (id) => (this.runId = id),
      );
      this.setContext(undefined); // smaller now; measured again at the next reply
      this.conv.transcript.push({ role: "user", text: "/compact" });
      this.conv.transcript.push({ role: "assistant", text: result.text, model: label, id: msgId, stats: result.stats, steps: result.steps, agent: true });
      this.post({ type: "assistantEnd", stats: result.stats, stopped: result.reason === "cancelled" });
    } catch (err) {
      this.post({ type: "assistantEnd", failed: !abort.signal.aborted, stopped: abort.signal.aborted });
      if (!abort.signal.aborted) this.post({ type: "error", message: `Compact: ${(err as Error).message}` });
    } finally {
      this.abort = undefined;
      this.runId = undefined;
      void this.store.save(this.conv);
    }
  }

  // ---------------------------------------------------------------- the commit task

  /** /commit: the Jarvis commit task, shown in the chat and written to the Source Control box. */
  private async commit(): Promise<void> {
    if (this.abort) {
      this.post({ type: "error", message: "Jarvis is still answering — stop it first." });
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    const msgId = ++this.msgCounter;
    const model = await this.effectiveModel();
    this.post({ type: "userMessage", text: "/commit" });
    this.post({ type: "assistantStart", id: msgId, model: `${model ?? "default"} · commit task`, loading: this.coldStart });
    const started = Date.now();
    let tokens = 0;
    this.phase(msgId, "Reading your changes…");
    try {
      const result = await generateCommitMessage(this.getClient(), this.extensionUri, {
        model,
        session: TASKS_SESSION,
        signal: abort.signal,
        onToken: (text) => {
          if (!tokens) this.phase(msgId, "Writing…");
          tokens++;
          this.post({ type: "token", text });
        },
      });
      result.repo.inputBox.value = result.message;
      this.step(msgId, { ok: true, label: `Written to the Source Control message box (${result.staged ? "staged changes" : "nothing staged: all changes"})` });
      this.post({ type: "assistantEnd", stats: { ms: Date.now() - started, tokens } });
    } catch (err) {
      this.post({ type: "assistantEnd", failed: !abort.signal.aborted, stopped: abort.signal.aborted });
      if (!abort.signal.aborted) this.post({ type: "error", message: `Commit message: ${(err as Error).message}` });
    } finally {
      this.abort = undefined;
    }
  }

  // ---------------------------------------------------------------- html

  private html(webview: vscode.Webview): string {
    const uri = (...p: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...p));
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
    const suggestion = (title: string, sub: string, prompt: string, mode: string) =>
      `<button data-prompt="${prompt}" data-mode="${mode}">${title}<span>${sub}</span></button>`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${uri("media", "chat.css")}">
  <title>Jarvis</title>
</head>
<body>
  <main id="messages">
    <div id="welcome" class="welcome">
      <svg class="logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21"/></svg>
      <h2>Jarvis</h2>
      <p>Your models, running on your Brain Server.</p>
      <div class="suggestions">
        ${suggestion("Explain this file", "or the selected lines", "Explain what this code does.", "active")}
        ${suggestion("Find bugs", "and propose fixes as patches", "/fix", "active")}
        ${suggestion("Add documentation", "docstrings / comments, as patches", "/doc", "active")}
        ${suggestion("Tour this project", "Jarvis reads the workspace itself", "Give me a short tour of this project: what it does, its structure and the main files.", "none")}
        ${suggestion("Write a commit message", "Jarvis commit task on your changes", "/commit", "none")}
      </div>
      <p class="hint">Type <kbd>/</kbd> for commands · paste images for vision models (👁)<br>Model and persona are below the input.</p>
    </div>
  </main>
  <footer class="composer">
    <div id="slashMenu" class="slash-menu" hidden></div>
    <div class="composer-box">
      <div id="pairBanner" class="pair-banner" hidden>Agent mode needs this VS Code paired with the Jarvis server.<button id="pairBtn">Pair device</button></div>
      <div id="ctxBar" class="ctx-bar" hidden><span class="ctx-gauge"><span id="ctxFill" class="ctx-fill"></span></span><span id="ctxText"></span></div>
      <div id="contextLine" class="context-line" title="Sent with your message">${ICON.file}<span id="contextChip"></span></div>
      <div id="attachments" class="attachments" hidden></div>
      <textarea id="input" rows="1" placeholder="Ask Jarvis…  ( / for commands )"></textarea>
      <div class="composer-row">
        <label class="pill" title="Chat: Jarvis answers. Agent: the Jarvis agents work in your workspace (needs pairing)">${ICON.mode}
          <select id="mode">
            <option value="chat">Chat</option>
            <option value="agent">Agent</option>
          </select>
        </label>
        <label class="pill" title="Context: what is sent with your message">${ICON.file}
          <select id="contextMode">
            <option value="none">No context</option>
            <option value="active">Active file</option>
            <option value="visible">Visible editors</option>
          </select>
        </label>
        <label class="pill" title="Model on the Brain Server"><span id="status" class="dot" title="Checking server…"></span>
          <select id="model"></select>
        </label>
        <label id="personaPill" class="pill" title="Persona: a system prompt from the Jarvis server">${ICON.persona}
          <select id="persona"></select>
        </label>
        <span id="pipelinePill" class="pill pipeline-pill" hidden>${ICON.pipeline}<span id="pipelineName"></span>
          <button id="leavePipeline" class="pill-x" title="Leave this pipeline">×</button>
        </span>
        <span class="spacer"></span>
        <button id="send" class="send" title="Send (Enter)">${ICON.send}</button>
        <button id="stop" class="send stop" title="Stop" hidden>${ICON.stop}</button>
      </div>
    </div>
  </footer>
  <script nonce="${nonce}" src="${uri("dist", "webview.js")}"></script>
</body>
</html>`;
  }
}

function reasonNote(reason?: string): string | undefined {
  if (!reason || reason === "finished" || reason === "completed" || reason === "done") return undefined;
  if (reason === "awaiting_user") return "Waiting for your answer";
  return reason.replace(/_/g, " ");
}
