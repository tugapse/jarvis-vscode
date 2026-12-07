import * as vscode from "vscode";
import { relPath } from "../context";
import { EditProposals, EditTarget, parseFenceInfo, resolvePath } from "../edits";
import { applyPatch as applyPatchText, isPatch, parsePatch } from "../patch";

type Post = (msg: unknown) => void;

/** Applies code blocks from chat replies to files (diff first) or inserts them at the cursor. */
export class CodeApplier {
  constructor(
    private readonly proposals: EditProposals,
    private readonly post: Post,
    /** The edit targets of the context sent with a reply (by assistant message id). */
    private readonly targetsOf: (msgId: number) => EditTarget[],
  ) {}

  /** Applies one code block (diff first); resolves true if the user accepted it. */
  async apply(msgId: number, block: number, info: string, code: string): Promise<boolean> {
    try {
      if (isPatch(code)) return await this.applyPatch(msgId, block, info, code);
      const resolved = await this.resolveTarget(msgId, info, code);
      if (!resolved) {
        this.post({ type: "applied", msgId, block, ok: false });
        return false;
      }
      const applied = await this.proposals.propose(resolved.target, code, resolved.isNew);
      this.post({ type: "applied", msgId, block, ok: applied });
      return applied;
    } catch (err) {
      this.post({ type: "applied", msgId, block, ok: false });
      this.post({ type: "error", message: `Could not apply: ${(err as Error).message}` });
      return false;
    }
  }

  /**
   * Apply all: the blocks one after another, each as its own diff to accept or reject. A patch
   * reads the file when its turn comes, so several patches to one file stack up.
   */
  async applyAll(msgId: number, blocks: { block: number; info: string; code: string }[]): Promise<void> {
    let applied = 0;
    for (const [index, b] of blocks.entries()) {
      this.post({ type: "applyAllProgress", msgId, index, total: blocks.length });
      if (await this.apply(msgId, b.block, b.info, b.code)) applied++;
    }
    this.post({ type: "applyAllProgress", msgId, done: true, applied, total: blocks.length });
  }

  async insert(msgId: number, block: number, code: string): Promise<void> {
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

  /** A SEARCH/REPLACE block: patch the file's current text, then show the diff. */
  private async applyPatch(msgId: number, block: number, info: string, code: string): Promise<boolean> {
    const fence = parseFenceInfo(info);
    const turn = this.targetsOf(msgId);
    let uri: vscode.Uri | undefined;
    if (fence.path) {
      const found = await resolvePath(fence.path);
      if (!found?.exists) {
        this.post({ type: "applied", msgId, block, ok: false });
        this.post({ type: "error", message: `Patch: can't find ${fence.path} in the workspace.` });
        return false;
      }
      uri = found.uri;
    } else {
      const files = [...new Map(turn.map((t) => [t.uri.toString(), t.uri])).values()];
      uri = files.length === 1 ? files[0] : (await this.pickTarget(files.map((u) => ({ uri: u }))))?.target.uri;
    }
    if (!uri) {
      this.post({ type: "applied", msgId, block, ok: false });
      return false;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const result = applyPatchText(doc.getText(), parsePatch(code));
    if (!result.applied) {
      this.post({ type: "applied", msgId, block, ok: false });
      this.post({ type: "error", message: `Patch for ${relPath(uri)} not applied:\n${result.errors.join("\n")}` });
      return false;
    }
    if (result.errors.length) {
      this.post({
        type: "error",
        message: `Patch for ${relPath(uri)}: ${result.applied} change(s) ready, ${result.errors.length} skipped:\n${result.errors.join("\n")}`,
      });
    }
    const applied = await this.proposals.proposeText({ uri }, result.text);
    this.post({ type: "applied", msgId, block, ok: applied });
    return applied;
  }

  private async resolveTarget(msgId: number, info: string, code: string): Promise<{ target: EditTarget; isNew: boolean } | undefined> {
    const fence = parseFenceInfo(info);
    const turn = this.targetsOf(msgId);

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
}
