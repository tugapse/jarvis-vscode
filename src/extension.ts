import * as vscode from "vscode";
import { JarvisClient } from "./api/client";
import { ChatViewProvider } from "./chat/ChatViewProvider";
import { selectionContext } from "./context";
import { EditProposals } from "./edits";

export function activate(context: vscode.ExtensionContext): void {
  const getClient = () =>
    new JarvisClient(vscode.workspace.getConfiguration("jarvis").get<string>("serverUrl", "http://localhost:9999"));

  const proposals = new EditProposals();
  const chat = new ChatViewProvider(context.extensionUri, getClient, proposals);
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = "jarvis.openChat";
  status.show();

  let timer: NodeJS.Timeout | undefined;
  const checkHealth = async (notify = false): Promise<void> => {
    const url = vscode.workspace.getConfiguration("jarvis").get<string>("serverUrl");
    try {
      const health = await getClient().health();
      const model = health.loaded ? health.model : "no model loaded";
      status.text = "$(hubot) Jarvis $(pass-filled)";
      status.tooltip = `Brain Server online at ${url}\nModel: ${model}${health.relay ? `\nRelay → ${health.relay}` : ""}`;
      status.backgroundColor = undefined;
      chat.setStatus(true, model);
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
    const seconds = Math.max(5, vscode.workspace.getConfiguration("jarvis").get<number>("healthIntervalSeconds", 30));
    timer = setInterval(() => void checkHealth(), seconds * 1000);
  };

  const requireSelection = () => {
    const ctx = selectionContext();
    if (!ctx) void vscode.window.showWarningMessage("Jarvis: select some code first.");
    return ctx;
  };

  context.subscriptions.push(
    proposals,
    status,
    { dispose: () => timer && clearInterval(timer) },
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewId, chat, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("jarvis.openChat", () =>
      vscode.commands.executeCommand(`${ChatViewProvider.viewId}.focus`),
    ),
    vscode.commands.registerCommand("jarvis.newChat", () => chat.newChat()),
    vscode.commands.registerCommand("jarvis.checkServer", () => checkHealth(true)),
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
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("jarvis.serverUrl")) void checkHealth();
      if (e.affectsConfiguration("jarvis.healthIntervalSeconds")) schedule();
    }),
  );

  void checkHealth();
  schedule();
}

export function deactivate(): void {}
