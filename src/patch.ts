// SEARCH/REPLACE patches, the same idea as the `patch_file` tool of the ai project:
// each hunk replaces one exact (unique) block of the file and keeps everything else.
//
//   <<<<<<< SEARCH
//   def add(a, b):
//   =======
//   def add(a, b):
//       """Add two numbers."""
//   >>>>>>> REPLACE

export interface Hunk {
  search: string;
  replace: string;
}

export interface PatchResult {
  text: string;
  applied: number;
  errors: string[];
  notes: string[];
}

const START = /^\s*<{5,9}\s*SEARCH\s*$/;
const MIDDLE = /^\s*={5,9}\s*$/;
const END = /^\s*>{5,9}\s*REPLACE\s*$/;

export function isPatch(code: string): boolean {
  return code.split("\n").some((l) => START.test(l));
}

export function parsePatch(code: string): Hunk[] {
  const hunks: Hunk[] = [];
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    if (!START.test(lines[i])) {
      i++;
      continue;
    }
    const search: string[] = [];
    const replace: string[] = [];
    i++;
    while (i < lines.length && !MIDDLE.test(lines[i])) search.push(lines[i++]);
    i++;
    while (i < lines.length && !END.test(lines[i])) replace.push(lines[i++]);
    i++;
    hunks.push({ search: search.join("\n"), replace: replace.join("\n") });
  }
  return hunks;
}

/** Applies every hunk in order. A hunk that fails is reported and skipped; the others still apply. */
export function applyPatch(original: string, hunks: Hunk[]): PatchResult {
  const crlf = original.includes("\r\n");
  let text = original.replace(/\r\n/g, "\n");
  const errors: string[] = [];
  const notes: string[] = [];
  let applied = 0;

  hunks.forEach((hunk, n) => {
    const label = `change ${n + 1} (${firstLine(hunk.search)})`;
    if (!hunk.search.trim()) {
      errors.push(`${label}: empty SEARCH block.`);
      return;
    }
    const result = applyHunk(text, hunk);
    if (typeof result === "string") {
      errors.push(`${label}: ${result}`);
      return;
    }
    text = result.text;
    if (result.note) notes.push(`${label}: ${result.note}`);
    applied++;
  });

  return { text: crlf ? text.replace(/\n/g, "\r\n") : text, applied, errors, notes };
}

function applyHunk(text: string, hunk: Hunk): { text: string; note?: string } | string {
  const search = hunk.search;
  const replace = hunk.replace;

  // 1. Exact match.
  const first = text.indexOf(search);
  if (first !== -1) {
    if (text.indexOf(search, first + 1) !== -1) return "the SEARCH text appears more than once; it needs more context.";
    return { text: text.slice(0, first) + replace + text.slice(first + search.length) };
  }

  // 2. Line by line, ignoring indentation and trailing spaces; replace is re-indented to the file.
  const fileLines = text.split("\n");
  const searchLines = trimBlankEdges(search.split("\n"));
  if (!searchLines.length) return "empty SEARCH block.";
  const key = (l: string) => l.trim();
  const matches: number[] = [];
  for (let i = 0; i + searchLines.length <= fileLines.length; i++) {
    let ok = true;
    for (let j = 0; j < searchLines.length && ok; j++) ok = key(fileLines[i + j]) === key(searchLines[j]);
    if (ok) matches.push(i);
  }
  if (matches.length === 0) return "the SEARCH text was not found in the file.";
  if (matches.length > 1) return "the SEARCH text appears more than once; it needs more context.";

  const at = matches[0];
  const fileIndent = leading(fileLines[at + firstNonBlank(searchLines)]);
  const searchIndent = leading(searchLines[firstNonBlank(searchLines)]);
  const replaceLines = trimBlankEdges(replace.split("\n")).map((l) => reindent(l, searchIndent, fileIndent));
  fileLines.splice(at, searchLines.length, ...replaceLines);
  return { text: fileLines.join("\n"), note: "matched ignoring indentation." };
}

function reindent(line: string, from: string, to: string): string {
  if (!line.trim()) return line;
  if (from && line.startsWith(from)) return to + line.slice(from.length);
  return to + line;
}

function trimBlankEdges(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
}

function firstNonBlank(lines: string[]): number {
  const i = lines.findIndex((l) => l.trim());
  return i === -1 ? 0 : i;
}

function leading(line: string): string {
  return line.match(/^[ \t]*/)?.[0] ?? "";
}

function firstLine(s: string): string {
  const l = s.split("\n").find((x) => x.trim())?.trim() ?? "";
  return l.length > 40 ? l.slice(0, 40) + "…" : l;
}
