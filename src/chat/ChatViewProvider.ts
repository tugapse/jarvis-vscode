import * as vscode from "vscode";
import { ChatMessage, JarvisClient } from "../api/client";
import { ContextMode, EditorContext, contextFor, relPath } from "../context";
import { EditProposals, EditTarget, parseFenceInfo, resolvePath } from "../edits";
import { applyPatch as applyPatchText, isPatch, parsePatch } from "../patch";
import { parseToolCalls, runTools, toolResultsMessage } from "../tools";

type FromWebview =
  | { type: "ready" }
  | { type: "send"; text: string; contextMode: ContextMode }
  | { type: "stop" }
  | { type: "newChat" }
  | { type: "setModel"; model: string }
  | { type: "refreshModels" }
  | { type: "apply"; msgId: number; block: number; info: string; code: string }
  | { type: "insert"; msgId: number; block: number; code: string };

const MAX_TOOL_ROUNDS = 8;
// Small local models follow the last message more than the system prompt: without this reminder
// gemma4 asked the user for the code instead of calling a tool (0/4), with it it called one (2/2).
const TOOLS_REMINDER =
  "\n\n[Workspace tools available: list_dir, read_file, smart_search, grep_file — reply with a ```tool block to use them.]";

const SYSTEM_PROMPT = `You are Jarvis, a coding assistant inside VS Code. Answer concisely in the user's language. Use Markdown.

## Reading the workspace
You have tools to read the user's open workspace (read-only). When the question is about their project or code
you have not been given, USE THE TOOLS YOURSELF — never ask the user to paste code or to run a tool.
Start with smart_search or list_dir to find the file, then read_file it. To call tools, reply with ONLY a tool block:
\`\`\`tool
list_dir: src
read_file: src/app.ts
smart_search: load_config | src
grep_file: src/app.ts | def \\w+
\`\`\`
- list_dir: <folder>  — files and folders ("." = workspace root)
- read_file: <file>  — the whole file
- smart_search: <pattern> | <folder, optional>  — regex (case-insensitive) in file names and contents
- grep_file: <file> | <pattern>  — matching lines of one file, with line numbers
One call per line; several lines run together. The results come back in the next message. Read before you change a file you have not seen. Do not invent file contents.

Example — user: "How does the app load its settings?" Your whole reply:
\`\`\`tool
smart_search: settings|config
\`\`\`
Then, with the results, read_file the right file and answer. You do not need permission to read.

## Changing files
The user applies your code blocks to files with one click, so:
- To change an existing file, use a patch block: the language is \`patch\` followed by the path, then one or more SEARCH/REPLACE pairs.
  SEARCH must be copied EXACTLY from the file (same indentation), only the few lines needed, and appear once in the file.
\`\`\`patch src/utils.py
<<<<<<< SEARCH
def add(a, b):
    return a + b
=======
def add(a, b):
    """Return the sum of a and b."""
    return a + b
>>>>>>> REPLACE
\`\`\`
- If you were given selected lines (File: <path>:<start>-<end>) and only change those, you may instead write
  \`\`\`ts src/app.ts:<start>-<end> with ONLY the new version of those lines.
- For a NEW file, write its complete content: \`\`\`ts src/new-file.ts
- Never write "..." or "rest unchanged". Code that is only an example goes in a block without a path.`;

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "jarvis.chatView";

  private view?: vscode.WebviewView;
  private ready = false;
  private queue: Array<() => void> = [];
  private history: ChatMessage[] = [];
  private abort?: AbortController;
  private msgCounter = 0;
  /** Edit targets of the context sent with each reply (by assistant message id). */
  private turnTargets = new Map<number, EditTarget[]>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getClient: () => JarvisClient,
    private readonly proposals: EditProposals,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")],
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
    this.history = [];
    this.turnTargets.clear();
    this.post({ type: "cleared" });
  }

  /** Tells the webview whether the server is up (from the status bar health check). */
  setStatus(online: boolean, model?: string): void {
    this.post({ type: "status", online, model });
  }

  private whenReady(fn: () => void): void {
    if (this.ready) fn();
    else this.queue.push(fn);
  }

  private post(msg: unknown): void {
    if (this.view && this.ready) void this.view.webview.postMessage(msg);
  }

  private async onMessage(msg: FromWebview): Promise<void> {
    switch (msg.type) {
      case "ready":
        this.ready = true;
        await this.loadModels();
        this.queue.splice(0).forEach((fn) => fn());
        break;
      case "send":
        await this.send(msg.text, contextFor(msg.contextMode));
        break;
      case "stop":
        this.abort?.abort();
        break;
      case "newChat":
        this.newChat();
        break;
      case "setModel":
        await vscode.workspace
          .getConfiguration("jarvis")
          .update("model", msg.model, vscode.ConfigurationTarget.Global);
        break;
      case "refreshModels":
        await this.loadModels();
        break;
      case "apply":
        await this.apply(msg.msgId, msg.block, msg.info, msg.code);
        break;
      case "insert":
        await this.insert(msg.msgId, msg.block, msg.code);
        break;
    }
  }

  private async loadModels(): Promise<void> {
    const selected = vscode.workspace.getConfiguration("jarvis").get<string>("model", "");
    try {
      const client = this.getClient();
      const [models, health] = await Promise.all([client.modelConfigs(), client.health()]);
      this.post({
        type: "models",
        models: models.filter((m) => m.loadable).map((m) => m.key),
        selected,
        loaded: health.loaded ? health.model : null,
      });
    } catch (err) {
      this.post({ type: "models", models: [], selected, loaded: null, error: (err as Error).message });
    }
  }

  private async send(prompt: string, context: EditorContext | null): Promise<void> {
    if (this.abort) {
      this.post({ type: "error", message: "Jarvis is still answering — stop it first." });
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    const targets = context?.targets ?? [];
    this.history.push({ role: "user", content: (context ? `${prompt}\n\n${context.text}` : prompt) + TOOLS_REMINDER });
    this.post({ type: "userMessage", text: prompt, contextLabel: context?.label });

    try {
      // The model may answer with a ```tool block: run the tools, send the results, ask again.
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const reply = await this.streamReply(targets, abort);
        if (reply === null) return; // stopped or failed
        const calls = parseToolCalls(reply);
        if (!calls.length) return;
        if (round === MAX_TOOL_ROUNDS) {
          this.post({ type: "error", message: `Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.` });
          return;
        }
        const results = await runTools(calls);
        if (abort.signal.aborted) return;
        this.post({ type: "toolResults", items: results.map((r) => ({ ok: r.ok, label: r.label })) });
        this.history.push({ role: "user", content: toolResultsMessage(results) });
      }
    } finally {
      this.abort = undefined;
    }
  }

  /** Streams one assistant reply into a new chat message; returns its text, or null if stopped/failed. */
  private async streamReply(targets: EditTarget[], abort: AbortController): Promise<string | null> {
    const msgId = ++this.msgCounter;
    this.turnTargets.set(msgId, targets);
    this.post({ type: "assistantStart", id: msgId });
    const model = vscode.workspace.getConfiguration("jarvis").get<string>("model", "") || undefined;
    let reply = "";
    try {
      await this.getClient().chatStream(this.history, {
        model,
        systemPrompt: SYSTEM_PROMPT,
        signal: abort.signal,
        onToken: (text) => {
          reply += text;
          this.post({ type: "token", text });
        },
      });
      this.history.push({ role: "assistant", content: reply });
      this.post({ type: "assistantEnd" });
      return reply;
    } catch (err) {
      if (abort.signal.aborted) {
        // Keep what arrived so the conversation stays coherent.
        if (reply) this.history.push({ role: "assistant", content: reply });
        this.post({ type: "assistantEnd", stopped: true });
      } else {
        this.post({ type: "assistantEnd", failed: true });
        this.post({ type: "error", message: (err as Error).message });
      }
      // Drop a trailing user message without an answer, so the next send starts clean.
      if (this.history.at(-1)?.role === "user") this.history.pop();
      return null;
    }
  }

  // ---------- applying code blocks ----------

  private async apply(msgId: number, block: number, info: string, code: string): Promise<void> {
    try {
      if (isPatch(code)) {
        await this.applyPatch(msgId, block, info, code);
        return;
      }
      const resolved = await this.resolveTarget(msgId, info, code);
      if (!resolved) return;
      const applied = await this.proposals.propose(resolved.target, code, resolved.isNew);
      this.post({ type: "applied", msgId, block, ok: applied });
    } catch (err) {
      this.post({ type: "error", message: `Could not apply: ${(err as Error).message}` });
    }
  }

  /** A SEARCH/REPLACE block: patch the file's current text, then show the diff. */
  private async applyPatch(msgId: number, block: number, info: string, code: string): Promise<void> {
    const fence = parseFenceInfo(info);
    let uri: vscode.Uri | undefined;
    if (fence.path) {
      const found = await resolvePath(fence.path);
      if (!found?.exists) {
        this.post({ type: "applied", msgId, block, ok: false });
        this.post({ type: "error", message: `Patch: can't find ${fence.path} in the workspace.` });
        return;
      }
      uri = found.uri;
    } else {
      const files = [...new Map((this.turnTargets.get(msgId) ?? []).map((t) => [t.uri.toString(), t.uri])).values()];
      if (files.length === 1) uri = files[0];
      else uri = (await this.pickTarget((this.turnTargets.get(msgId) ?? []).map((t) => ({ uri: t.uri }))))?.target.uri;
    }
    if (!uri) {
      this.post({ type: "applied", msgId, block, ok: false });
      return;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const result = applyPatchText(doc.getText(), parsePatch(code));
    if (!result.applied) {
      this.post({ type: "applied", msgId, block, ok: false });
      this.post({ type: "error", message: `Patch for ${relPath(uri)} not applied:\n${result.errors.join("\n")}` });
      return;
    }
    if (result.errors.length) {
      this.post({
        type: "error",
        message: `Patch for ${relPath(uri)}: ${result.applied} change(s) ready, ${result.errors.length} skipped:\n${result.errors.join("\n")}`,
      });
    }
    const applied = await this.proposals.proposeText({ uri }, result.text);
    this.post({ type: "applied", msgId, block, ok: applied });
  }

  private async resolveTarget(
    msgId: number,
    info: string,
    code: string,
  ): Promise<{ target: EditTarget; isNew: boolean } | undefined> {
    const fence = parseFenceInfo(info);
    const turn = this.turnTargets.get(msgId) ?? [];

    if (fence.path) {
      const found = await resolvePath(fence.path);
      if (!found) {
        void vscode.window.showErrorMessage(`Jarvis: can't find ${fence.path} (no workspace folder open).`);
        return undefined;
      }
      if (fence.startLine) {
        const start = fence.startLine - 1;
        return { target: { uri: found.uri, range: { start, end: (fence.endLine ?? fence.startLine) - 1 } }, isNew: false };
      }
      // A path without lines, for a file sent as a selection: if the block is about the size of the
      // selection, the model most likely rewrote only those lines.
      const sel = turn.find((t) => t.uri.toString() === found.uri.toString() && t.range);
      if (sel?.range && found.exists) {
        const selLines = sel.range.end - sel.range.start + 1;
        const doc = await vscode.workspace.openTextDocument(found.uri);
        const codeLines = code.split("\n").length;
        if (codeLines < doc.lineCount * 0.6 && codeLines <= selLines * 3 + 5) return { target: sel, isNew: false };
      }
      return { target: { uri: found.uri }, isNew: !found.exists };
    }

    if (turn.length === 1) return { target: turn[0], isNew: false };
    return this.pickTarget(turn);
  }

  /** Asks where a code block without a path should go. */
  private async pickTarget(turn: EditTarget[]): Promise<{ target: EditTarget; isNew: boolean } | undefined> {
    type Item = vscode.QuickPickItem & { target: EditTarget };
    const items: Item[] = turn.map((t) => ({
      label: t.range ? `$(selection) ${relPath(t.uri)}:${t.range.start + 1}-${t.range.end + 1}` : `$(file) ${relPath(t.uri)}`,
      description: t.range ? "replace these lines" : "replace the whole file",
      target: t,
    }));
    const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
    if (editor) {
      const doc = editor.document;
      if (!editor.selection.isEmpty) {
        const { start, end } = editor.selection;
        items.push({
          label: `$(selection) ${relPath(doc.uri)}:${start.line + 1}-${end.line + 1}`,
          description: "current selection",
          target: { uri: doc.uri, range: { start: start.line, end: end.line } },
        });
      }
      if (!items.some((i) => !i.target.range && i.target.uri.toString() === doc.uri.toString())) {
        items.push({ label: `$(file) ${relPath(doc.uri)}`, description: "active editor, whole file", target: { uri: doc.uri } });
      }
    }
    if (!items.length) {
      void vscode.window.showWarningMessage("Jarvis: open a file to apply this code to.");
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(items, { title: "Apply Jarvis code to…" });
    return pick ? { target: pick.target, isNew: false } : undefined;
  }

  private async insert(msgId: number, block: number, code: string): Promise<void> {
    const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
    if (!editor) {
      void vscode.window.showWarningMessage("Jarvis: open a file to insert the code into.");
      return;
    }
    const ok = await editor.edit((eb) => {
      for (const sel of editor.selections) eb.replace(sel, code);
    });
    this.post({ type: "applied", msgId, block, ok, inserted: true });
    if (ok) await vscode.window.showTextDocument(editor.document, editor.viewColumn);
  }

  private html(webview: vscode.Webview): string {
    const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", file));
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${media("chat.css")}">
  <title>Jarvis</title>
</head>
<body>
  <header class="toolbar">
    <span id="status" class="dot" title="Checking server…"></span>
    <select id="model" title="Model"></select>
    <button id="refresh" class="icon" title="Reload models">⟳</button>
  </header>
  <main id="messages">
    <div id="empty" class="empty">
      <p><strong>Jarvis</strong> is ready.</p>
      <p>Ask anything, or select code and run <em>Jarvis: Explain Selection</em>.</p>
      <p>Pick a context below and ask for a change: code blocks get an <em>Apply</em> button that shows a diff first.</p>
      <p>Jarvis can also read your workspace on its own (list folders, read files, search, grep).</p>
    </div>
  </main>
  <footer class="composer">
    <label class="ctx">Context
      <select id="contextMode">
        <option value="none">None</option>
        <option value="active">Active file / selection</option>
        <option value="visible">Visible editors</option>
      </select>
    </label>
    <textarea id="input" rows="3" placeholder="Ask Jarvis…  (Enter to send, Shift+Enter for a new line)"></textarea>
    <div class="actions">
      <button id="send">Send</button>
      <button id="stop" class="secondary" hidden>Stop</button>
    </div>
  </footer>
  <script nonce="${nonce}" src="${media("chat.js")}"></script>
</body>
</html>`;
  }
}
