import * as vscode from "vscode";
import { ChatMessage, SessionContent } from "./api/client";

export interface Step {
  ok: boolean;
  label: string;
}

export interface AssistantItem {
  role: "assistant";
  text: string;
  model?: string;
  id?: number;
  stats?: { ms: number; tokens: number };
  /** Tool calls and results of this reply (local tools in chat mode, agent steps in agent mode). */
  steps?: Step[];
  /** The reply came from an agent run. */
  agent?: boolean;
}

/** What the chat shows (the webview re-renders a conversation from this). */
export type TranscriptItem = { role: "user"; text: string; contextLabel?: string } | AssistantItem;

/** Transcripts saved before v0.7 kept tool results as separate items: `{ role: "tools", items }`. */
type LegacyItem = TranscriptItem | { role: "tools"; items: Step[] };

/**
 * Folds everything between two user messages into one reply: older transcripts have one item per
 * tool round plus separate "tools" items.
 */
export function normalizeTranscript(items: LegacyItem[]): TranscriptItem[] {
  const out: TranscriptItem[] = [];
  let reply: AssistantItem | undefined;
  for (const item of items) {
    if (item.role === "user") {
      reply = undefined;
      out.push(item);
      continue;
    }
    if (!reply) {
      reply = { role: "assistant", text: "", steps: [] };
      out.push(reply);
    }
    if (item.role === "tools") {
      reply.steps = [...(reply.steps ?? []), ...item.items];
      continue;
    }
    reply.text = reply.text && item.text ? `${reply.text}\n\n${item.text}` : reply.text || item.text;
    reply.steps = [...(reply.steps ?? []), ...(item.steps ?? [])];
    reply.model ??= item.model;
    reply.id = item.id ?? reply.id;
    reply.agent ||= item.agent || (item.model ?? "").endsWith("· agent") || undefined;
    if (item.stats) {
      const s = reply.stats ?? { ms: 0, tokens: 0 };
      reply.stats = { ms: s.ms + item.stats.ms, tokens: s.tokens + item.stats.tokens };
    }
  }
  return out;
}

export interface Conversation {
  id: string;
  title: string;
  updated: number;
  history: ChatMessage[]; // what the model sees (without images)
  transcript: TranscriptItem[];
  /** Session id of the agent runs of this conversation (agent mode continues it). */
  agentSession?: string;
  /** Session id of the chat agent runs (pipeline "chat") of this conversation. */
  chatSession?: string;
  /** Pipeline this conversation was switched to with its slash command (/plan), until the user leaves it. */
  pipeline?: string;
  /** Session id of the runs of `pipeline`. */
  pipelineSession?: string;
  /** Context use of the last reply, for the context bar. */
  context?: ContextInfo;
}

/** Context use shown in the bar above the input (like the web UI's CTX gauge). */
export interface ContextInfo {
  /** 0–100+: of an agent run, its pressure before the last model call; of a local chat, the prompt over the window. */
  percent: number;
  /** "3/24": the agent run's step, while it works. */
  step?: string;
  /** Local chat: prompt tokens and the model's context window. */
  tokens?: number;
  window?: number;
  source: "agent" | "chat";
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
    const conv = this.list().find((c) => c.id === id);
    return conv && { ...conv, transcript: normalizeTranscript(conv.transcript) };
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
  const transcript: LegacyItem[] = [];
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
  const firstUser = transcript.find((t): t is Extract<LegacyItem, { role: "user" }> => t.role === "user");
  return {
    id,
    title: content.session_title || titleFrom(firstUser?.text ?? ""),
    updated: Number.isNaN(updated) ? Date.now() : updated,
    history,
    transcript: normalizeTranscript(transcript),
  };
}
