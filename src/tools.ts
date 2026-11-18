import * as path from "path";
import * as vscode from "vscode";

// Read-only tools the model can call from the chat. The model writes a ```tool block:
//
//   ```tool
//   list_dir: src
//   read_file: src/app.ts
//   smart_search: load_config | src        (pattern | optional folder)
//   grep_file: src/app.ts | def \w+         (file | pattern)
//   ```
//
// The extension runs them inside the workspace and sends the results back as the next message.

export type ToolName = "read_file" | "list_dir" | "smart_search" | "grep_file";

export interface ToolCall {
  name: ToolName;
  arg: string;
}

export interface ToolResult {
  call: ToolCall;
  ok: boolean;
  label: string; // short line for the chat, e.g. "Read src/app.ts (120 lines)"
  text: string; // what goes back to the model
}

const MAX_FILE_CHARS = 60_000;
const MAX_DIR_ENTRIES = 300;
const MAX_SEARCH_RESULTS = 50;
const MAX_SEARCH_FILES = 3000;
const MAX_SEARCH_FILE_BYTES = 1_000_000;
const ALIASES: Record<string, ToolName> = {
  read_file: "read_file",
  list_dir: "list_dir",
  read_dir: "list_dir",
  smart_search: "smart_search",
  search: "smart_search",
  grep_file: "grep_file",
  grep: "grep_file",
};
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "out", ".angular", ".next"]);

/** Tool calls in a reply: every line of every ```tool block. */
export function parseToolCalls(reply: string): ToolCall[] {
  const calls: ToolCall[] = [];
  const re = /^`{3,}\s*tools?\s*\n([\s\S]*?)^`{3,}\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(reply))) {
    for (const line of m[1].split("\n")) {
      const t = line.trim().match(/^(\w+)\s*[:(]\s*(.*?)\)?\s*$/);
      const name = t && ALIASES[t[1].toLowerCase()];
      if (!t || !name) continue;
      calls.push({ name, arg: t[2].trim().replace(/^["'`]|["'`]$/g, "") });
    }
  }
  return calls;
}

export async function runTools(calls: ToolCall[]): Promise<ToolResult[]> {
  const results: ToolResult[] = [];
  for (const call of calls) {
    try {
      const run = { read_file: readFile, list_dir: listDir, smart_search: smartSearch, grep_file: grepFile }[call.name];
      results.push(await run(call));
    } catch (err) {
      results.push({ call, ok: false, label: `${call.name} ${call.arg}: ${(err as Error).message}`, text: `${call.name}: ${call.arg}\nERROR: ${(err as Error).message}` });
    }
  }
  return results;
}

/** The message sent back to the model with every result. */
export function toolResultsMessage(results: ToolResult[]): string {
  return (
    "Tool results (read-only, from the user's workspace):\n\n" +
    results.map((r) => r.text).join("\n\n") +
    "\n\nContinue with the user's request. Call more tools only if you still need them."
  );
}

function root(): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) throw new Error("no workspace folder is open");
  return folder.uri;
}

/** Resolves a model path inside the workspace; refuses anything outside it. */
function resolveInWorkspace(p: string): { uri: vscode.Uri; rel: string } {
  const base = root();
  let clean = p.replace(/\\/g, "/").replace(/^\.\/?/, "").trim();
  if (clean === "" || clean === "/") clean = ".";
  const abs = path.isAbsolute(clean) ? path.normalize(clean) : path.join(base.fsPath, clean);
  const rel = path.relative(base.fsPath, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("outside the workspace, not allowed");
  return { uri: vscode.Uri.file(abs), rel: rel === "" ? "." : rel.replace(/\\/g, "/") };
}

async function readFile(call: ToolCall): Promise<ToolResult> {
  const { uri, rel } = resolveInWorkspace(call.arg);
  // Prefer the open (possibly unsaved) editor content.
  const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
  let text: string;
  let language = open?.languageId ?? "";
  if (open) {
    text = open.getText();
  } else {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type & vscode.FileType.Directory) throw new Error("is a directory, use list_dir");
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.subarray(0, 8000).includes(0)) throw new Error("binary file");
    text = new TextDecoder().decode(bytes);
    language = path.extname(rel).slice(1);
  }
  let note = "whole file";
  if (text.length > MAX_FILE_CHARS) {
    text = text.slice(0, MAX_FILE_CHARS);
    note = "TRUNCATED, do not rewrite the whole file";
  }
  const lines = text.split("\n").length;
  const ticks = text.includes("```") ? "````" : "```";
  return {
    call,
    ok: true,
    label: `Read ${rel} (${lines} lines)`,
    text: `File: ${rel} (${note})\n${ticks}${language}\n${text}\n${ticks}`,
  };
}

async function listDir(call: ToolCall): Promise<ToolResult> {
  const { uri, rel } = resolveInWorkspace(call.arg || ".");
  const entries = await vscode.workspace.fs.readDirectory(uri);
  entries.sort((a, b) => {
    const da = a[1] & vscode.FileType.Directory ? 0 : 1;
    const db = b[1] & vscode.FileType.Directory ? 0 : 1;
    return da - db || a[0].localeCompare(b[0]);
  });
  const shown = entries.filter(([name, type]) => !(type & vscode.FileType.Directory && SKIP_DIRS.has(name)));
  const lines = shown.slice(0, MAX_DIR_ENTRIES).map(([name, type]) => (type & vscode.FileType.Directory ? `${name}/` : name));
  const more = shown.length > MAX_DIR_ENTRIES ? `\n… ${shown.length - MAX_DIR_ENTRIES} more` : "";
  return {
    call,
    ok: true,
    label: `Listed ${rel === "." ? "workspace root" : rel + "/"} (${shown.length} entries)`,
    text: `Directory: ${rel}/\n${lines.join("\n") || "(empty)"}${more}`,
  };
}

/** "a | b" → ["a", "b"] (only the first " | " splits, so a regex may still contain "|"). */
function splitArg(arg: string): [string, string] {
  const i = arg.indexOf(" | ");
  return i === -1 ? [arg.trim(), ""] : [arg.slice(0, i).trim(), arg.slice(i + 3).trim()];
}

function toRegex(pattern: string): RegExp {
  try {
    return new RegExp(pattern, "i");
  } catch {
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  }
}

async function readText(uri: vscode.Uri): Promise<string | null> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
  if (open) return open.getText();
  const stat = await vscode.workspace.fs.stat(uri);
  if (stat.size > MAX_SEARCH_FILE_BYTES) return null;
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.subarray(0, 8000).includes(0)) return null;
  return new TextDecoder().decode(bytes);
}

/** Pattern in file names and contents across the workspace (or one folder). */
async function smartSearch(call: ToolCall): Promise<ToolResult> {
  const [pattern, folder] = splitArg(call.arg);
  if (!pattern) throw new Error("no pattern given");
  const re = toRegex(pattern);
  const { uri: dir, rel: dirRel } = resolveInWorkspace(folder || ".");
  const base = root();
  const include = new vscode.RelativePattern(dir, "**/*");
  const exclude = `**/{${[...SKIP_DIRS].join(",")}}/**`;
  const files = await vscode.workspace.findFiles(include, exclude, MAX_SEARCH_FILES);
  files.sort((a, b) => a.fsPath.localeCompare(b.fsPath));

  const names: string[] = [];
  const hits: string[] = [];
  let total = 0;
  for (const file of files) {
    const rel = path.relative(base.fsPath, file.fsPath).replace(/\\/g, "/");
    if (re.test(path.basename(rel))) names.push(rel);
    if (hits.length >= MAX_SEARCH_RESULTS) {
      continue;
    }
    let text: string | null;
    try {
      text = await readText(file);
    } catch {
      continue;
    }
    if (text === null) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      total++;
      if (hits.length < MAX_SEARCH_RESULTS) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
    }
  }
  const more = total > hits.length ? `\n… more matches not shown; narrow the pattern or the folder` : "";
  const where = dirRel === "." ? "workspace" : dirRel + "/";
  return {
    call,
    ok: true,
    label: `Searched "${pattern}" in ${where} (${names.length} names, ${hits.length}${more ? "+" : ""} lines)`,
    text:
      `smart_search "${pattern}" in ${where}\n` +
      `Matching file names:\n${names.slice(0, MAX_SEARCH_RESULTS).join("\n") || "(none)"}\n` +
      `Matching lines (path:line: text):\n${hits.join("\n") || "(none)"}${more}`,
  };
}

/** Pattern inside one file, with line numbers and one line of context. */
async function grepFile(call: ToolCall): Promise<ToolResult> {
  const [file, pattern] = splitArg(call.arg);
  if (!pattern) throw new Error('use "grep_file: <file> | <pattern>"');
  const re = toRegex(pattern);
  const { uri, rel } = resolveInWorkspace(file);
  const text = await readText(uri);
  if (text === null) throw new Error("binary or too large");
  const lines = text.split("\n");
  const show = new Set<number>();
  let count = 0;
  lines.forEach((l, i) => {
    if (re.test(l) && count++ < MAX_SEARCH_RESULTS) [i - 1, i, i + 1].forEach((k) => k >= 0 && k < lines.length && show.add(k));
  });
  const out: string[] = [];
  let last = -2;
  for (const i of [...show].sort((a, b) => a - b)) {
    if (i > last + 1 && out.length) out.push("--");
    out.push(`${i + 1}${re.test(lines[i]) ? ":" : "-"} ${lines[i]}`);
    last = i;
  }
  return {
    call,
    ok: true,
    label: `Grep "${pattern}" in ${rel} (${count} matches)`,
    text: `grep_file ${rel} "${pattern}" (${count} matches; "N:" = match, "N-" = context)\n${out.join("\n") || "(no matches)"}`,
  };
}
