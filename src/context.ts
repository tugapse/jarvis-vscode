import * as vscode from "vscode";

/** Max characters of a whole file sent as context (selections are sent whole). */
const MAX_FILE_CHARS = 60_000;

export interface EditorContext {
  label: string; // shown in the chat, e.g. "src/app.ts:10-24"
  text: string; // what goes into the prompt
}

/** The selection of the active editor, or null when there is none. */
export function selectionContext(editor = vscode.window.activeTextEditor): EditorContext | null {
  if (!editor || editor.selection.isEmpty) return null;
  const { start, end } = editor.selection;
  const code = editor.document.getText(editor.selection);
  const path = vscode.workspace.asRelativePath(editor.document.uri);
  const range = start.line === end.line ? `${start.line + 1}` : `${start.line + 1}-${end.line + 1}`;
  return {
    label: `${path}:${range}`,
    text: fence(`${path} (lines ${range})`, editor.document.languageId, code),
  };
}

/** The selection if there is one, else the whole active file (truncated). */
export function activeEditorContext(): EditorContext | null {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return null;
  const selection = selectionContext(editor);
  if (selection) return selection;

  const path = vscode.workspace.asRelativePath(editor.document.uri);
  let code = editor.document.getText();
  let note = "";
  if (code.length > MAX_FILE_CHARS) {
    code = code.slice(0, MAX_FILE_CHARS);
    note = " (truncated)";
  }
  return { label: path, text: fence(`${path}${note}`, editor.document.languageId, code) };
}

function fence(title: string, language: string, code: string): string {
  const ticks = code.includes("```") ? "````" : "```";
  return `File: ${title}\n${ticks}${language}\n${code}\n${ticks}`;
}
