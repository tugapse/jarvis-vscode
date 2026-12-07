## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| **Extension Activation Logic** | [src/extension.ts](/src/extension.ts) |

This component serves as the primary entry point and lifecycle manager for the VS Code extension. Its core responsibility is to initialize all necessary services—such as authentication, chat providers, status bar indicators, and command handlers—when the extension is activated. It manages the connection state to the remote Jarvis server, handles configuration loading, and sets up periodic health checks to ensure the connection remains active and functional.

Architecturally, this file acts as the main controller layer for the extension. It orchestrates interactions between various sub-components, including the [AuthStore](/src/auth.md) for credential management, the [JarvisClient](/src/api/client.md) for remote communication, and the [ChatViewProvider](/src/chat/ChatViewProvider.md) for user interaction. It registers all public commands and event listeners to integrate the Jarvis functionality deeply into the VS Code environment.

## 2. Public API & Interfaces
This file contains no public exports.

## 3. Implementation Details & Side Effects
- **Core Logic:** The `activate` function initializes the extension by setting up a unique client ID, establishing connections to the configured server URL, and setting up recurring timers for health checks. It registers several commands (`jarvis.pair`, `jarvis.openChat`, `jarvis.generateCommitMessage`, etc.) that delegate complex tasks to specialized modules. The `checkHealth` function polls the server for status and usage statistics.
- **Side Effects:** Interacts heavily with the VS Code API (status bar, configuration, window events), reads/writes to `context.globalState` and `context.workspaceState`, and makes network calls via `JarvisClient` to the configured server URL.
- **Error Handling:** Catches errors during health checks, updating the status bar to indicate server offline status and displaying error messages to the user. Command execution includes specific error handling, such as checking for Git repository availability before generating commit messages.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- `jarvis.serverUrl` — Specifies the URL of the Jarvis backend server. Defaults to `http://localhost:9999`.
- `jarvis.healthIntervalSeconds` — Determines how frequently the extension checks the server's health. Defaults to `30` seconds.
- `jarvis.clientId` — A persistent identifier used by the extension to tag sessions with the server.

**Module Dependencies:**
- **Standard/External:** `crypto`, `vscode`, `NodeJS.Timeout`
- **Internal:** [JarvisClient](/src/api/client.md), [AuthStore](/src/auth.md), [ChatViewProvider](/src/chat/ChatViewProvider.md), [EditProposals](/src/edits.md), [ConversationStore](/src/history.md), [selectionContext](/src/context.ts), [generateCommitMessage](/src/commit.ts), [pickRepository](/src/commit.ts)
