import * as path from "path";
import * as vscode from "vscode";

/** Where a code block from the chat should go. */
export interface EditTarget {
  uri: vscode.Uri;
  /** Lines to replace (0-based, inclusive). Absent = the whole file. */
  range?: { start: number; end: number };
}

export interface FenceInfo {
  lang: string;
  path?: string;
  startLine?: number; // 1-based, as written by the model
  endLine?: number;
}

const SCHEME = "jarvis-proposal";

/**
 * Parses a fence info string. Accepted shapes (models vary):
 *   ts src/app.ts   ·   ts src/app.ts:10-20   ·   ts:src/app.ts   ·   src/app.ts   ·   ts
 */
export function parseFenceInfo(info: string): FenceInfo {
  const parts = info.trim().split(/\s+/).filter(Boolean);
  let lang = "";
  let file: string | undefined;
  if (parts.length >= 2) {
    lang = parts[0];
    file = parts.slice(1).join(" ");
  } else if (parts.length === 1) {
    const colon = parts[0].indexOf(":");
    const head = colon > 0 ? parts[0].slice(0, colon) : parts[0];
    const drive = /^[A-Za-z]:[\\/]/.test(parts[0]);
    if (colon > 0 && !drive && !/[\\/.]/.test(head) && !/^\d/.test(parts[0].slice(colon + 1))) {
      lang = head;
      file = parts[0].slice(colon + 1);
    } else if (/[\\/]|\.\w+(:\d+(-\d+)?)?$/.test(parts[0])) {
      file = parts[0];
    } else {
      lang = parts[0];
    }
  }
  const out: FenceInfo = { lang };
  if (file) {
    const m = file.match(/^(.*?):(\d+)(?:-(\d+))?$/);
    if (m) {
      out.path = m[1];
      out.startLine = Number(m[2]);
      out.endLine = Number(m[3] ?? m[2]);
    } else {
      out.path = file;
    }
  }
  return out;
}

/** Resolves a path written by the model to a file: open documents first, then the workspace. */
export async function resolvePath(p: string): Promise<{ uri: vscode.Uri; exists: boolean } | null> {
  const clean = p.replace(/^["'`]|["'`]$/g, "").replace(/^\.\//, "");
  const norm = clean.replace(/\\/g, "/");

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") continue;
    const rel = vscode.workspace.asRelativePath(doc.uri, false).replace(/\\/g, "/");
    if (rel === norm || doc.uri.fsPath.replace(/\\/g, "/").endsWith("/" + norm)) {
      return { uri: doc.uri, exists: true };
    }
  }

  if (path.isAbsolute(clean)) {
    const uri = vscode.Uri.file(clean);
    return { uri, exists: await exists(uri) };
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const folder of folders) {
    const uri = vscode.Uri.joinPath(folder.uri, norm);
    if (await exists(uri)) return { uri, exists: true };
  }
  const found = await vscode.workspace.findFiles(`**/${norm}`, "**/node_modules/**", 2);
  if (found.length === 1) return { uri: found[0], exists: true };
  if (folders.length) return { uri: vscode.Uri.joinPath(folders[0].uri, norm), exists: false };
  return null;
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

interface Proposal {
  target: vscode.Uri;
  isNew: boolean;
  original: string;
  proposed: string;
  resolve: (applied: boolean) => void;
}

/** Shows chat code as a diff against the real file and applies it only when the user accepts. */
export class EditProposals implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private proposals = new Map<string, Proposal>();
  private counter = 0;
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, this),
      vscode.commands.registerCommand("jarvis.acceptProposal", (uri?: vscode.Uri) => this.finish(uri, true)),
      vscode.commands.registerCommand("jarvis.rejectProposal", (uri?: vscode.Uri) => this.finish(uri, false)),
    );
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.proposals.get(uri.toString())?.proposed ?? "";
  }

  /** Opens the diff for a code block (whole file or a line range); resolves true if applied. */
  async propose(target: EditTarget, code: string, isNew = false): Promise<boolean> {
    if (isNew) return this.proposeText(target, ensureTrailingNewline(code), true);
    const doc = await vscode.workspace.openTextDocument(target.uri);
    const proposed = target.range ? replaceLines(doc, target.range, code) : matchEol(doc, ensureTrailingNewline(code));
    return this.proposeText(target, proposed, false);
  }

  /** Opens the diff for the complete new text of a file; resolves true if applied. */
  async proposeText(target: EditTarget, proposed: string, isNew = false): Promise<boolean> {
    let original = "";
    if (!isNew) {
      original = (await vscode.workspace.openTextDocument(target.uri)).getText();
      if (proposed === original) {
        void vscode.window.showInformationMessage("Jarvis: no changes — the file already has this content.");
        return false;
      }
    }

    const name = path.basename(target.uri.path);
    const proposalUri = vscode.Uri.from({ scheme: SCHEME, path: `/${++this.counter}/${name}` });
    const result = new Promise<boolean>((resolve) =>
      this.proposals.set(proposalUri.toString(), { target: target.uri, isNew, original, proposed, resolve }),
    );

    const left = isNew ? vscode.Uri.from({ scheme: SCHEME, path: `/empty/${name}` }) : target.uri;
    const where = target.range ? ` (lines ${target.range.start + 1}-${target.range.end + 1})` : isNew ? " (new file)" : "";
    await vscode.commands.executeCommand("vscode.diff", left, proposalUri, `Jarvis ↔ ${name}${where}`, {
      preview: false,
    });

    void vscode.window
      .showInformationMessage(`Apply Jarvis's changes to ${vscode.workspace.asRelativePath(target.uri)}?`, "Accept", "Reject")
      .then((choice) => {
        if (choice) void this.finish(proposalUri, choice === "Accept");
      });
    return result;
  }

  private async finish(uri: vscode.Uri | undefined, accept: boolean): Promise<void> {
    const key = (uri ?? this.activeProposalUri())?.toString();
    const proposal = key ? this.proposals.get(key) : undefined;
    if (!key || !proposal) return;
    this.proposals.delete(key);

    let applied = false;
    if (accept) {
      const edit = new vscode.WorkspaceEdit();
      if (proposal.isNew) {
        edit.createFile(proposal.target, { ignoreIfExists: true });
        edit.insert(proposal.target, new vscode.Position(0, 0), proposal.proposed);
      } else {
        const doc = await vscode.workspace.openTextDocument(proposal.target);
        if (doc.getText() !== proposal.original) {
          const go = await vscode.window.showWarningMessage(
            "The file changed since Jarvis proposed this. Apply anyway (your newer edits will be replaced)?",
            { modal: true },
            "Apply anyway",
          );
          if (go !== "Apply anyway") {
            proposal.resolve(false);
            await this.closeDiff(key);
            return;
          }
        }
        edit.replace(proposal.target, new vscode.Range(0, 0, doc.lineCount, 0), proposal.proposed);
      }
      applied = await vscode.workspace.applyEdit(edit);
      if (applied) {
        void vscode.window.showInformationMessage(
          `Jarvis: changes applied to ${vscode.workspace.asRelativePath(proposal.target)} (not saved — Ctrl+Z to undo).`,
        );
      } else {
        void vscode.window.showErrorMessage("Jarvis: could not apply the changes.");
      }
    }
    proposal.resolve(applied);
    await this.closeDiff(key);
    if (applied) await vscode.window.showTextDocument(proposal.target, { preview: false });
  }

  private activeProposalUri(): vscode.Uri | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (input instanceof vscode.TabInputTextDiff && input.modified.scheme === SCHEME) return input.modified;
    return undefined;
  }

  private async closeDiff(key: string): Promise<void> {
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === key);
    if (tabs.length) await vscode.window.tabGroups.close(tabs);
  }

  dispose(): void {
    for (const p of this.proposals.values()) p.resolve(false);
    this.proposals.clear();
    this.disposables.forEach((d) => d.dispose());
  }
}

function ensureTrailingNewline(s: string): string {
  return s.endsWith("\n") ? s : s + "\n";
}

function matchEol(doc: vscode.TextDocument, text: string): string {
  return doc.eol === vscode.EndOfLine.CRLF ? text.replace(/\r?\n/g, "\r\n") : text;
}

/** The whole document text with lines start..end (0-based, inclusive) replaced by `code`. */
function replaceLines(doc: vscode.TextDocument, range: { start: number; end: number }, code: string): string {
  const eol = doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const lines = doc.getText().split(/\r?\n/);
  const start = Math.max(0, Math.min(range.start, lines.length));
  const end = Math.max(start, Math.min(range.end, lines.length - 1));
  const replacement = code.replace(/\r?\n$/, "").split(/\r?\n/);
  lines.splice(start, end - start + 1, ...replacement);
  return lines.join(eol);
}
