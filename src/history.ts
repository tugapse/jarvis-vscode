import * as vscode from "vscode";
import { ChatMessage, SessionContent } from "./api/client";

/** What the chat shows (the webview re-renders a conversation from this). */
export type TranscriptItem =
  | { role: "user"; text: string; contextLabel?: string }
  | { role: "assistant"; text: string; model?: string; id?: number; stats?: { ms: number; tokens: number } }
  | { role: "tools"; items: Array<{ ok: boolean; label: string }> };

export interface Conversation {
  id: string;
  title: string;
  updated: number;
  history: ChatMessage[]; // what the model sees (without images)
  transcript: TranscriptItem[];
  /** Session id of the agent runs of this conversation (agent mode continues it). */
  agentSession?: string;
}

const KEY = "jarvis.conversations";
const MAX_CONVERSATIONS = 40;

/** Conversations saved per workspace (VS Code workspaceState). */
export class ConversationStore {
  constructor(private readonly state: vscode.Memento) {}

  list(): Conversation[] {
    return (this.state.get<Conversation[]>(KEY) ?? []).sort((a, b) => b.updated - a.updated);
  }

  get(id: string): Conversation | undefined {
    return this.list().find((c) => c.id === id);
  }

  async save(conv: Conversation): Promise<void> {
    if (!conv.transcript.length) return;
    const history = conv.history.map(({ role, content }) => ({ role, content }));
    const others = this.list().filter((c) => c.id !== conv.id);
    await this.state.update(KEY, [{ ...conv, history, updated: Date.now() }, ...others].slice(0, MAX_CONVERSATIONS));
  }

  async remove(id: string): Promise<void> {
    await this.state.update(KEY, this.list().filter((c) => c.id !== id));
  }

  async clear(): Promise<void> {
    await this.state.update(KEY, []);
  }
}

export function newConversationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? line.slice(0, 57) + "…" : line || "New chat";
}

/** Where the extension keeps its sessions on the Jarvis server. */
export const SESSION_FOLDER = "vscode";
export const TASKS_SESSION = { folder: "vscode/tasks", id: "commit", title: "VS Code · commit messages" };

/**
 * Rebuilds a conversation from a server session (when there is no local copy, e.g. another
 * VS Code window or machine). User messages lose the attached context and the tools reminder in the
 * chat view, but the model still gets them in full.
 */
export function conversationFromSession(id: string, content: SessionContent, reminder: string): Conversation {
  const history: ChatMessage[] = [];
  const transcript: TranscriptItem[] = [];
  for (const m of content.messages ?? []) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    history.push({ role: m.role, content: m.content });
    if (m.role === "assistant") {
      transcript.push({ role: "assistant", text: m.content, model: content.model });
    } else if (m.content.startsWith("Tool results")) {
      const reads = (m.content.match(/^(File|Directory|smart_search|grep_file)\b.*$/gm) ?? []).map((l) => l.slice(0, 80));
      transcript.push({ role: "tools", items: reads.length ? reads.map((label) => ({ ok: true, label })) : [{ ok: true, label: "Tool results" }] });
    } else {
      let text = m.content.endsWith(reminder) ? m.content.slice(0, -reminder.length) : m.content;
      const files = [...text.matchAll(/^File: (\S+)/gm)].map((f) => f[1]);
      const cut = text.search(/\n\nFile: /);
      if (cut !== -1) text = text.slice(0, cut);
      transcript.push({ role: "user", text: text.trim(), contextLabel: files.length ? files.join(", ") : undefined });
    }
  }
  const updated = content.last_updated ? Date.parse(content.last_updated) : Date.now();
  const firstUser = transcript.find((t): t is Extract<TranscriptItem, { role: "user" }> => t.role === "user");
  return {
    id,
    title: content.session_title || titleFrom(firstUser?.text ?? ""),
    updated: Number.isNaN(updated) ? Date.now() : updated,
    history,
    transcript,
  };
}
