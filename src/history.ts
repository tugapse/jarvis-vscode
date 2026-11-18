import * as vscode from "vscode";
import { ChatMessage } from "./api/client";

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
