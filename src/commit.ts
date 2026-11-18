import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { JarvisClient, SessionRef } from "./api/client";

// The Jarvis `commit` task: the same template `git diff --staged | ai -t commit` uses.
// Template: <AI dir>/user/task/commit.md (your copy) or the one bundled from the ai project.

const MAX_DIFF_CHARS = 60_000;

interface GitRepository {
  rootUri: vscode.Uri;
  inputBox: { value: string };
  diff(cached?: boolean): Promise<string>;
}

interface GitApi {
  repositories: GitRepository[];
}

function gitApi(): GitApi | undefined {
  const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>("vscode.git");
  return ext?.isActive ? ext.exports.getAPI(1) : undefined;
}

/** The repository of the clicked Source Control panel, the active file, or the only one. */
export function pickRepository(arg?: { rootUri?: vscode.Uri }): GitRepository | undefined {
  const api = gitApi();
  if (!api?.repositories.length) return undefined;
  if (arg?.rootUri) {
    const hit = api.repositories.find((r) => r.rootUri.toString() === arg.rootUri!.toString());
    if (hit) return hit;
  }
  const active = vscode.window.activeTextEditor?.document.uri.fsPath;
  if (active) {
    const hit = api.repositories
      .filter((r) => active.startsWith(r.rootUri.fsPath + path.sep))
      .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0];
    if (hit) return hit;
  }
  return api.repositories[0];
}

export function commitTemplate(extensionUri: vscode.Uri): { text: string; source: string } {
  const aiDir = process.env.AI_ASSISTANT_DIRECTORY || path.join(os.homedir(), "Ai");
  const user = path.join(aiDir, "user", "task", "commit.md");
  try {
    return { text: fs.readFileSync(user, "utf8"), source: user };
  } catch {
    const bundled = vscode.Uri.joinPath(extensionUri, "media", "tasks", "commit.md").fsPath;
    return { text: fs.readFileSync(bundled, "utf8"), source: "bundled template" };
  }
}

export interface CommitResult {
  message: string;
  repo: GitRepository;
  staged: boolean;
}

/**
 * Generates a commit message for the repository's staged changes (or all changes when nothing is
 * staged), streaming it through `onToken`.
 */
export async function generateCommitMessage(
  client: JarvisClient,
  extensionUri: vscode.Uri,
  opts: { repo?: GitRepository; model?: string; session?: SessionRef; signal?: AbortSignal; onToken?: (text: string) => void },
): Promise<CommitResult> {
  const repo = opts.repo ?? pickRepository();
  if (!repo) throw new Error("no Git repository is open (is the Git extension enabled?)");

  let staged = true;
  let diff = await repo.diff(true);
  if (!diff.trim()) {
    staged = false;
    diff = await repo.diff(false);
  }
  if (!diff.trim()) throw new Error("there are no changes to commit");
  if (diff.length > MAX_DIFF_CHARS) diff = diff.slice(0, MAX_DIFF_CHARS) + "\n[diff truncated]";

  const template = commitTemplate(extensionUri);
  let system = "";
  try {
    system = await client.prompt("system-prompt/task");
  } catch {
    /* the task prompt is optional */
  }

  // Without a model the server swaps to its "default" config: use the loaded one instead.
  let model = opts.model;
  if (!model) {
    try {
      const health = await client.brainHealth();
      if (health.loaded) model = health.model;
    } catch {
      /* offline: chatStream reports it */
    }
  }

  const message = await client.chatStream([{ role: "user", content: `${template.text.trimEnd()}\n${diff}` }], {
    model,
    session: opts.session,
    systemPrompt: system || undefined,
    signal: opts.signal,
    onToken: opts.onToken ?? (() => undefined),
  });
  return { message: cleanMessage(message), repo, staged };
}

/** Removes thinking blocks and code fences some models add despite the template. */
export function cleanMessage(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/^\s*```[\w-]*\s*\n/, "")
    .replace(/\n```\s*$/, "")
    .trim();
}
