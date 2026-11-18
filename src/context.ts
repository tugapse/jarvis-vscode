import * as vscode from "vscode";
import { EditTarget } from "./edits";

/** Max characters of a whole file sent as context (selections are sent whole). */
const MAX_FILE_CHARS = 60_000;
/** Max characters for all visible editors together. */
const MAX_TOTAL_CHARS = 120_000;

export type ContextMode = "none" | "active" | "visible";

export interface EditorContext {
  label: string; // shown in the chat, e.g. "src/app.ts:10-24"
  text: string; // what goes into the prompt
  targets: EditTarget[]; // where code blocks without a path should go
}

/** The selection of the active editor, or null when there is none. */
export function selectionContext(editor = vscode.window.activeTextEditor): EditorContext | null {
  if (!editor || editor.selection.isEmpty) return null;
  const sel = editor.selection;
  // A selection ending at column 0 of a line does not include that line.
  const endLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
  const doc = editor.document;
  const code = doc.getText(new vscode.Range(sel.start.line, 0, endLine, doc.lineAt(endLine).text.length));
  const file = relPath(doc.uri);
  const range = sel.start.line === endLine ? `${sel.start.line + 1}` : `${sel.start.line + 1}-${endLine + 1}`;
  return {
    label: `${file}:${range}`,
    text: fence(`${file}:${sel.start.line + 1}-${endLine + 1}`, doc.languageId, code, "selected lines"),
    targets: [{ uri: doc.uri, range: { start: sel.start.line, end: endLine } }],
  };
}

/** The selection if there is one, else the whole active file (truncated). */
export function activeEditorContext(): EditorContext | null {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return null;
  return selectionContext(editor) ?? fileContext(editor.document, MAX_FILE_CHARS);
}

/** Every visible editor (split views): selections where there are some, else whole files. */
export function visibleEditorsContext(): EditorContext | null {
  const seen = new Set<string>();
  const parts: EditorContext[] = [];
  let budget = MAX_TOTAL_CHARS;
  const editors = [vscode.window.activeTextEditor, ...vscode.window.visibleTextEditors].filter(
    (e): e is vscode.TextEditor => !!e && (e.document.uri.scheme === "file" || e.document.uri.scheme === "untitled"),
  );
  for (const editor of editors) {
    const key = editor.document.uri.toString();
    if (seen.has(key) || budget <= 0) continue;
    seen.add(key);
    const ctx = selectionContext(editor) ?? fileContext(editor.document, Math.min(MAX_FILE_CHARS, budget));
    budget -= ctx.text.length;
    parts.push(ctx);
  }
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  return {
    label: parts.map((p) => p.label).join(", "),
    text: parts.map((p) => p.text).join("\n\n"),
    targets: parts.flatMap((p) => p.targets),
  };
}

export function contextFor(mode: ContextMode): EditorContext | null {
  if (mode === "active") return activeEditorContext();
  if (mode === "visible") return visibleEditorsContext();
  return null;
}

function fileContext(doc: vscode.TextDocument, maxChars: number): EditorContext {
  const file = relPath(doc.uri);
  let code = doc.getText();
  let note = "whole file";
  if (code.length > maxChars) {
    code = code.slice(0, maxChars);
    note = "TRUNCATED, do not rewrite the whole file";
  }
  return { label: file, text: fence(file, doc.languageId, code, note), targets: [{ uri: doc.uri }] };
}

export function relPath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, false);
}

function fence(title: string, language: string, code: string, note: string): string {
  const ticks = code.includes("```") ? "````" : "```";
  return `File: ${title} (${note})\n${ticks}${language}\n${code}\n${ticks}`;
}

/** Short labels of what each context mode would send right now (for the chip above the input). */
export function contextLabels(): { active: string | null; visible: string | null } {
  const label = (e: vscode.TextEditor) => {
    const file = relPath(e.document.uri);
    if (e.selection.isEmpty) return file;
    const { start, end } = e.selection;
    const last = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
    return start.line === last ? `${file}:${start.line + 1}` : `${file}:${start.line + 1}-${last + 1}`;
  };
  const isFile = (e?: vscode.TextEditor): e is vscode.TextEditor =>
    !!e && (e.document.uri.scheme === "file" || e.document.uri.scheme === "untitled");
  const active = vscode.window.activeTextEditor;
  const visible = [active, ...vscode.window.visibleTextEditors].filter(isFile);
  const names = [...new Set(visible.map(label))];
  return { active: isFile(active) ? label(active) : null, visible: names.length ? names.join(", ") : null };
}
