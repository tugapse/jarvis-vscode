## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| ChatViewProvider | /src/chat/ChatViewProvider.ts |

This component is the primary provider for the VS Code Webview panel dedicated to the Jarvis chat interface. Its core responsibility is managing the entire lifecycle of the chat session, including handling user input, maintaining conversation state, communicating with the backend Jarvis API, and rendering the interactive UI elements within the webview. It orchestrates the flow between user actions and the underlying AI agent or chat pipeline.

Architecturally, `ChatViewProvider` acts as the controller layer for the chat feature. It interfaces with the `JarvisClient` to interact with the remote server, uses `ConversationStore` to persist local session history, and utilizes `CodeApplier` to apply edits proposed by the AI. It integrates various context providers, such as those from [src/chat/context.ts](/src/chat/context.ts), to enrich prompts sent to the model.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `ChatViewProvider` | Class | Implements `vscode.WebviewViewProvider`. Manages the chat view lifecycle, handles incoming webview messages, and controls the conversation state. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The class manages conversation state (`conv`), handles incoming messages (`onMessage`) from the webview, and routes them to appropriate handlers like `runAgentChat` (for chat pipeline interaction) or `runConversation` (for direct chat interaction). It manages session restoration (`restore`) and history browsing (`showHistory`).
- **Side Effects:** Interacts heavily with the filesystem via `vscode.workspace.getWorkspaceFolder` and `vscode.window.activeTextEditor` to determine the current working directory (`agentCwd`). It communicates with the network via `this.getClient()` to interact with the Jarvis server. It reads/writes configuration via `vscode.workspace.getConfiguration`.
- **Error Handling:** Catches errors from API calls (e.g., `JarvisApiError`) during agent runs, implementing fallback logic (`fallsBackOn`) if the server is too old or busy. It handles abort signals (`AbortController`) to gracefully stop ongoing operations.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- `jarvis.model` — Determines the AI model to use for requests. Defaults to the last known or server-loaded model.
- `jarvis.persona` — Specifies the system prompt persona to use for the conversation. Defaults to an empty string (built-in persona).
- `jarvis.chatEngine` — Determines whether chat requests should be routed to the server's agent (`"agents"`) or handled locally (`"local"`). Defaults to `"auto"`.
- `jarvis.serverUrl` — The URL of the Jarvis server. Defaults to `"http://localhost:9999"`.

**Module Dependencies:**
- **Standard/External:** `os`, `vscode`
- **Internal:** [../api/client](/../api/client.ts), [../commit](/../commit.ts), [../context](/../context.ts), [../edits](/../edits.ts), [../history](/../history.ts), [../tools](/../tools.ts), ./agent, ./apply, ./prompts
