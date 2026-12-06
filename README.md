# Jarvis for VS Code

Chat with your [JARVIS AI](https://github.com/tugapse/ai) Brain Server from VS Code.
The extension is just another client of `ai server`, like jarvis-web.

## Features (v0.6)

**Chat**
- Streaming answers with Markdown (tables, quotes, task lists), syntax-highlighted code in your theme's colours, collapsible `<think>` blocks.
- Chat and agent replies look the same: a live phase line ("Thinking…", "Running read_file src/app.ts…"), a collapsible **Steps** list of the tools used, the answer, and any approval cards. All tool rounds of a question stay in one reply.
- Each reply shows the model, time and ≈tokens/s; **Copy** the whole reply, **↻ Regenerate** the last chat reply, **Stop** at any time.
- **Context** picker with a live chip of what will be sent: *No context*, *Active file / selection*, *Visible editors*.
- **Slash commands** (type `/`): `/explain`, `/fix`, `/doc`, `/tests`, `/review` (with the active context), `/commit`, `/new`.
- **Below the input:** three small selectors — *context* (📄), *model* (with the server status dot; *⟳ Reload list* at the end) and *persona* (👤: any system prompt of your Jarvis server; the tool and edit rules are always added). Long names are grouped by folder.
- **Images:** paste a picture into the input for models with vision (marked 👁 in the model list).
- **Sessions on the Jarvis server:** every chat is saved as a server session (folder `vscode`), like the web UI does, identified by this extension's own client id. *Jarvis: Sessions* (history icon in the panel title) lists them together with the local copies; picking one continues it, also from another VS Code window. Unpaired, the server shows the extension only its own sessions; deleting on the server needs a paired device (phase 3), so the trash button removes the local copy only. Commit-task runs go to `vscode/tasks/commit`.

**Changing code**
- Finished replies get **Apply** / **Insert** / **Copy** on each code block. *Apply* opens a diff; accept with ✓ in the diff title bar (or the notification), reject with ✗. Changes are applied unsaved (Ctrl+Z undoes them).
- For existing files Jarvis answers with SEARCH/REPLACE **patches** (```` ```patch src/utils.py ````), like the `patch_file` tool of the ai project: exact match first, then ignoring indentation; changes that don't match are listed and the rest still apply.
- A block with a path and lines (```` ```ts src/app.ts:10-20 ````) replaces those lines; a new path creates the file.

**Who answers in Chat mode**
- With a Jarvis server on **this machine** (`localhost`, e.g. a relay `ai server --relay http://gpu-box:9999`) at ai v3.29+, Chat goes through the server's **chat agent** (pipeline `chat`): it reads the workspace, the project knowledge, memory and the web with the server's tools, streams its answer as it writes it, and proposes changes as patches you *Apply*. Your persona is passed along. Follow-up questions continue the same agent session.
- Otherwise (server on another machine, older server, images attached, not paired, or an agent run already in progress on an ai server older than v3.30) the model answers with the extension's own read-only tools below; a note on the reply says why when the chat agent was tried and couldn't take it.
- From ai v3.30 the server runs several agents at once (`SERVER_AGENT_MAX_RUNS`, default 2): if all are busy, the reply shows the server's error instead of answering locally (the local chat would be refused too while runs go).
- `jarvis.chatEngine`: `auto` (default), `agents` (always the chat agent, errors instead of falling back) or `local` (always the extension's tools).

**Reading the workspace (read-only, local chat)**
- Jarvis calls `list_dir`, `read_file`, `smart_search` (regex in names and contents) and `grep_file` on its own; the extension runs them inside the workspace only and lists what was read in the reply's steps. Up to 8 rounds per question.

**Jarvis tasks**
- **Commit message:** the Jarvis (robot) button in the Source Control title bar (or `/commit`) runs the Jarvis `commit` task on the staged changes (all changes if nothing is staged) and writes the message into the commit box. It uses your `~/Ai/user/task/commit.md` (or `$AI_ASSISTANT_DIRECTORY`) and falls back to the template bundled from the ai project.

**Agents (paired devices)**
- **Mode pill → Agent:** the Jarvis agents (the same pipelines as `ai agent` and the web UI) work in the open workspace folder, with their own tools. The reply shows the live phase, the steps (tool calls and results) and the agents' messages.
- **Approvals:** risky tools (`write_file`, `execute_command`, …) show a card with a preview and **Allow / Always / Deny**; nothing runs without your answer (the server denies after 10 minutes).
- **Pipeline pill:** pick the pipeline (default, small, multi, …). Agent turns of a conversation continue the same agent session; **Stop** cancels the run on the server.
- **Pairing:** *Jarvis: Pair Device* (or the button above the input). The server prints a 6-digit code in its terminal; type it in VS Code. The token is kept in VS Code's secret storage (per server URL) and sent as Bearer; *Jarvis: Unpair Device* revokes it.
- Agents run where the server runs. To work on this machine's files with the models on another machine, run a relay here (`ai server --relay http://gpu-box:9999`) and point `jarvis.serverUrl` at it (e.g. `http://localhost:9999`); the extension asks the relayed Brain which model is loaded.

**Status bar**
- `Jarvis ✓ 37%`: server health and how full the context of the last request was (`/api/v1/stats`). Click to open the chat.

## Settings

| Setting | Default | |
|---|---|---|
| `jarvis.serverUrl` | `http://localhost:9999` | Brain Server URL, e.g. `http://server-x:9999` |
| `jarvis.model` | `""` | Model config key (empty = server default) |
| `jarvis.persona` | `""` | Server system prompt used as persona, e.g. `system-prompt/agents/jarvis` |
| `jarvis.agentPipeline` | `""` | Agent pipeline (empty = the server's default) |
| `jarvis.chatEngine` | `auto` | Who answers in Chat mode: `auto`, `agents` (the server's chat agent) or `local` (the extension's own tools) |
| `jarvis.healthIntervalSeconds` | `30` | Status bar check interval |

The machine running VS Code must be in the server's `SERVER_TRUSTED_NETWORKS`. LAN and Tailscale ranges are trusted by default.

## Develop

```bash
npm install
npm run build        # or: npm run watch
# F5 in VS Code → "Run Jarvis Extension"
npm run package      # → jarvis-vscode-<version>.vsix
code --install-extension jarvis-vscode-0.6.1.vsix
```
