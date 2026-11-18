import * as crypto from "crypto";
import * as vscode from "vscode";
import { JarvisClient } from "./api/client";
import { AuthStore } from "./auth";
import { ChatViewProvider } from "./chat/ChatViewProvider";
import { generateCommitMessage, pickRepository } from "./commit";
import { selectionContext } from "./context";
import { EditProposals } from "./edits";
import { ConversationStore, TASKS_SESSION } from "./history";

export function activate(context: vscode.ExtensionContext): void {
  const config = () => vscode.workspace.getConfiguration("jarvis");
  // A persistent id sent as the jarvis_client cookie, like the web UI: the server tags the sessions
  // this extension creates with it and lists them back (all of them only for paired devices).
  let clientId = context.globalState.get<string>("jarvis.clientId");
  if (!clientId) {
    clientId = `vscode-${crypto.randomUUID()}`;
    void context.globalState.update("jarvis.clientId", clientId);
  }
  const serverUrl = () => config().get<string>("serverUrl", "http://localhost:9999");
  const auth = new AuthStore(context.secrets);
  const getClient = () => new JarvisClient(serverUrl(), clientId, auth.tokenSync(serverUrl()));

  const proposals = new EditProposals();
  const store = new ConversationStore(context.workspaceState);
  const chat = new ChatViewProvider(context.extensionUri, getClient, proposals, store);
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = "jarvis.openChat";
  status.show();

  // ---------------------------------------------------------------- status bar

  let timer: NodeJS.Timeout | undefined;
  const checkHealth = async (notify = false): Promise<void> => {
    const url = config().get<string>("serverUrl");
    const client = getClient();
    try {
      const health = await client.brainHealth();
      const model = health.loaded ? health.model : "no model loaded";
      const pairedLine = client.paired ? "\nThis device is paired (agents enabled)" : "\nNot paired: chat only (Jarvis: Pair Device for agents)";
      let usage = "";
      let usageLine = "";
      try {
        const s = await client.stats();
        if (s.window) {
          usage = ` ${Math.round(s.usage_percent)}%`;
          usageLine = `\nContext of the last request: ${s.total_tokens.toLocaleString()} / ${s.window.toLocaleString()} tokens (${Math.round(s.usage_percent)}%)`;
        }
      } catch {
        /* stats are optional */
      }
      status.text = `$(hubot) Jarvis$(pass-filled)${client.paired ? "$(key)" : ""}${usage}`;
      status.tooltip = `Jarvis server online at ${url}\nModel: ${model}${health.relay ? `\nRelay → ${health.relay}` : ""}${usageLine}${pairedLine}`;
      status.backgroundColor = undefined;
      chat.setStatus(true, health.loaded ? health.model : undefined);
      if (notify) void vscode.window.showInformationMessage(`Jarvis: online at ${url} (${model}).`);
    } catch (err) {
      status.text = "$(hubot) Jarvis $(error)";
      status.tooltip = `Brain Server offline at ${url}\nRun \`ai server\` there, or change jarvis.serverUrl.`;
      status.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      chat.setStatus(false);
      if (notify) void vscode.window.showErrorMessage(`Jarvis: ${(err as Error).message}`);
    }
  };
  const schedule = () => {
    if (timer) clearInterval(timer);
    const seconds = Math.max(5, config().get<number>("healthIntervalSeconds", 30));
    timer = setInterval(() => void checkHealth(), seconds * 1000);
  };

  // ---------------------------------------------------------------- context chip

  let contextTimer: NodeJS.Timeout | undefined;
  const contextChanged = () => {
    if (contextTimer) clearTimeout(contextTimer);
    contextTimer = setTimeout(() => chat.pushContext(), 150);
  };

  // ---------------------------------------------------------------- commands

  const requireSelection = () => {
    const ctx = selectionContext();
    if (!ctx) void vscode.window.showWarningMessage("Jarvis: select some code first.");
    return ctx;
  };

  const commitFromScm = async (arg?: { rootUri?: vscode.Uri }) => {
    const repo = pickRepository(arg);
    if (!repo) {
      void vscode.window.showErrorMessage("Jarvis: no Git repository is open.");
      return;
    }
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.SourceControl, title: "Jarvis is writing the commit message…", cancellable: true },
      async (_progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        let streamed = "";
        try {
          const result = await generateCommitMessage(getClient(), context.extensionUri, {
            repo,
            model: config().get<string>("model", "") || undefined,
            session: TASKS_SESSION,
            signal: abort.signal,
            onToken: (text) => {
              streamed += text;
              repo.inputBox.value = streamed.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trimStart();
            },
          });
          repo.inputBox.value = result.message;
          if (!result.staged) void vscode.window.showInformationMessage("Jarvis: nothing was staged, so the message describes all changes.");
        } catch (err) {
          if (!abort.signal.aborted) void vscode.window.showErrorMessage(`Jarvis: ${(err as Error).message}`);
        }
      },
    );
  };

  context.subscriptions.push(
    auth,
    auth.onDidChange(() => {
      void chat.refreshAuth();
      void checkHealth();
    }),
    vscode.commands.registerCommand("jarvis.pair", () => auth.pair(serverUrl(), clientId!)),
    vscode.commands.registerCommand("jarvis.unpair", async () => {
      const ok = await vscode.window.showWarningMessage(`Unpair this VS Code from ${serverUrl()}?`, { modal: true }, "Unpair");
      if (ok) await auth.unpair(serverUrl(), clientId!);
    }),
    proposals,
    status,
    { dispose: () => timer && clearInterval(timer) },
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewId, chat, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("jarvis.openChat", () => vscode.commands.executeCommand(`${ChatViewProvider.viewId}.focus`)),
    vscode.commands.registerCommand("jarvis.newChat", () => chat.newChat()),
    vscode.commands.registerCommand("jarvis.showHistory", () => chat.showHistory()),
    vscode.commands.registerCommand("jarvis.checkServer", () => checkHealth(true)),
    vscode.commands.registerCommand("jarvis.generateCommitMessage", commitFromScm),
    vscode.commands.registerCommand("jarvis.explainSelection", async () => {
      const ctx = requireSelection();
      if (ctx) await chat.ask("Explain what this code does, step by step, and point out any problems.", ctx);
    }),
    vscode.commands.registerCommand("jarvis.askSelection", async () => {
      const ctx = requireSelection();
      if (!ctx) return;
      const question = await vscode.window.showInputBox({
        title: `Ask Jarvis about ${ctx.label}`,
        prompt: "Your question about the selected code",
        ignoreFocusOut: true,
      });
      if (question?.trim()) await chat.ask(question.trim(), ctx);
    }),
    vscode.window.onDidChangeActiveTextEditor(contextChanged),
    vscode.window.onDidChangeTextEditorSelection(contextChanged),
    vscode.window.onDidChangeVisibleTextEditors(contextChanged),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("jarvis.serverUrl")) {
        void auth.load(serverUrl()).then(() => {
          void checkHealth();
          void chat.refreshAuth();
        });
      }
      if (e.affectsConfiguration("jarvis.healthIntervalSeconds")) schedule();
    }),
  );

  void auth.load(serverUrl()).then(() => {
    void checkHealth();
    void chat.refreshAuth();
  });
  schedule();
}

export function deactivate(): void {}
