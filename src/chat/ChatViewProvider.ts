import * as vscode from "vscode";
import { ChatMessage, JarvisClient } from "../api/client";
import { EditorContext, activeEditorContext } from "../context";

type FromWebview =
  | { type: "ready" }
  | { type: "send"; text: string; includeContext: boolean }
  | { type: "stop" }
  | { type: "newChat" }
  | { type: "setModel"; model: string }
  | { type: "refreshModels" };

const SYSTEM_PROMPT =
  "You are Jarvis, a coding assistant inside VS Code. Answer concisely in the user's language. " +
  "Use Markdown and fenced code blocks with a language tag.";

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "jarvis.chatView";

  private view?: vscode.WebviewView;
  private ready = false;
  private queue: Array<() => void> = [];
  private history: ChatMessage[] = [];
  private abort?: AbortController;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getClient: () => JarvisClient,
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
        await this.send(msg.text, msg.includeContext ? activeEditorContext() : null);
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
    const content = context ? `${prompt}\n\n${context.text}` : prompt;
    this.history.push({ role: "user", content });
    this.post({ type: "userMessage", text: prompt, contextLabel: context?.label });
    this.post({ type: "assistantStart" });

    const abort = new AbortController();
    this.abort = abort;
    const model = vscode.workspace.getConfiguration("jarvis").get<string>("model", "") || undefined;
    let reply = "";
    try {
      reply = await this.getClient().chatStream(
        [{ role: "system", content: SYSTEM_PROMPT }, ...this.history],
        {
          model,
          signal: abort.signal,
          onToken: (text) => this.post({ type: "token", text }),
        },
      );
      this.history.push({ role: "assistant", content: reply });
      this.post({ type: "assistantEnd" });
    } catch (err) {
      if (abort.signal.aborted) {
        // Keep what arrived so the conversation stays coherent.
        if (reply) this.history.push({ role: "assistant", content: reply });
        else this.history.pop();
        this.post({ type: "assistantEnd", stopped: true });
      } else {
        this.history.pop();
        this.post({ type: "assistantEnd", failed: true });
        this.post({ type: "error", message: (err as Error).message });
      }
    } finally {
      this.abort = undefined;
    }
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
    </div>
  </main>
  <footer class="composer">
    <label class="ctx"><input type="checkbox" id="includeContext"> Include active file / selection</label>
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
