# Jarvis for VS Code — Guide

How to set the extension up, what each part does and what happens behind it. The
[README](../README.md) has the short version.

> Written for v0.9.1, with ai v3.31. Changes per version: [CHANGELOG](../CHANGELOG.md).

## 1. How it fits together

The extension is a client of the JARVIS Brain Server (`ai server`, from
[tugapse/ai](https://github.com/tugapse/ai)), like the web UI. It has no backend of its own: the
models, the agents and their tools all live in the server.

```
 VS Code (this machine)                       GPU machine
 ┌──────────────────────┐   HTTP   ┌──────────────────────┐   HTTP   ┌──────────────────────┐
 │ Jarvis extension     │ ───────▶ │ ai server --relay    │ ───────▶ │ ai server            │
 │ chat panel, commands │          │ agents + tools run   │          │ (Brain: the models)  │
 └──────────────────────┘          │ here, on your files  │          └──────────────────────┘
                                   └──────────────────────┘
```

Agents read and write files **where the server runs**. So there are two ways to set it up:

| Setup | `jarvis.serverUrl` | What you get |
|---|---|---|
| **Relay on this machine** (recommended) | `http://localhost:9999` | The models run on the GPU machine; the agents (and the chat agent) work on the files of the workspace open here. |
| **Brain directly** | `http://gpu-box:9999` | Plain chat, with the extension's own read-only tools; agent mode works on the GPU machine's files, not yours. |

Start a relay with `ai server --relay http://gpu-box:9999` (or install it as a service:
`ai service install`, with `SERVER_RELAY_URL` set in `config.json`). The machine running VS Code
must be in the Brain's `SERVER_TRUSTED_NETWORKS` (LAN and Tailscale are trusted by default).

## 2. Install

```bash
code --install-extension jarvis-vscode-0.9.1.vsix
```

Then set `jarvis.serverUrl` (Settings → *Jarvis*) and reload the window. The status bar shows
*Jarvis* with a filled dot when the server answers (a key when paired).

To build the `.vsix` yourself, see [Develop](#9-develop).

## 3. Pairing

Chat works without pairing. Agents, the chat agent and deleting server sessions need a **paired
device**:

1. Run *Jarvis: Pair Device* (or the button above the input in Agent mode).
2. The server prints a 6-digit code in **its own terminal** (or its service log).
3. Type the code in VS Code.

The token is kept in VS Code's secret storage, per server URL, and sent as `Authorization: Bearer`.
*Jarvis: Unpair Device* revokes it.

## 4. The chat panel

Open it from the Activity Bar (Jarvis icon), the status bar, or *Jarvis: Open Chat*.

**One reply per question.** Every answer, in Chat and Agent mode, shows the same thing:

- a live **phase** line while it works: what the agent says it is doing ("Checking requirements_dev.txt…"), the tool running ("Running read_file src/app.ts…"), then "Writing the answer…";
- a collapsible **Steps** list: each tool used, with its argument and status (failed tools are marked);
- the answer, streamed as it is written (Markdown, tables, highlighted code, collapsible `<think>`);
- approval cards when an agent wants to run a risky tool;
- model, time and ≈tokens/s at the end, with **Copy** (tool blocks left out) and, for the last chat
  reply, **↻ Regenerate**. **Stop** cancels at any time.

**The context bar** above the input shows how full the context is, like the web UI's CTX gauge:
`ctx 23% · step 3/24 · agent` while and after an agent reply (the run's context use before its last
model call, and its step), or `ctx 12% · 2,880 / 24,000 tok · chat` after a local chat reply (the
prompt over the model's window). It turns orange from 70% and red from 90%; then `/compact` makes
room. It is kept per conversation.

**Below the input** three small selectors: *context* (📄), *model* (with the server status dot and
*⟳ Reload list*), and *persona* (👤, Chat mode). The model list shows only the server's **agent
models** (`models/agents/`), since replies come from agent runs. A chip above the input
shows what context will be sent:

| Context | Sent with the question |
|---|---|
| No context | nothing |
| Active file / selection | the selection, or the whole active file |
| Visible editors | every visible editor |

**Slash commands** (type `/`): `/explain`, `/fix`, `/doc`, `/tests`, `/review` (with the current
context; they run in the mode picked below the input, like any prompt and the buttons of a new chat:
in Chat mode `/fix` and `/doc` answer with patches to *Apply*, in Agent mode the agent edits the
files itself, asking before it writes), `/commit` (commit message), `/new` (new conversation), `/compact` (as in the TUI: the
server compresses the context of this conversation's session, the active pipeline's or else the
current mode's, and consolidates long-term memory; needs ai v3.31), and the **pipeline shortcuts** of
the server, as in the `ai agent` TUI: `/plan` (talk an idea through into a plan) and `/knowledge`
(answers from the knowledge and memory of all your projects). A shortcut switches the conversation
to that pipeline, with its own session, and the text after it is sent as the first message
(`/plan add dark mode`). While it is active a highlighted pill shows its name, every message goes to
it (in Chat and Agent mode), and **×** on the pill (or `/new`) leaves it. Any pipeline with a
`"command"` in its file gets a shortcut; it needs a paired device and an open folder, like Agent mode.

**Editor commands:** select code, right-click → *Jarvis: Explain Selection* or *Ask Jarvis…*.

**Images:** paste a picture into the input for models with vision (👁 in the model list). Questions
with images always go to the local chat (below).

## 5. Who answers in Chat mode

Chat mode has two engines; the extension picks one per question (`jarvis.chatEngine: auto`).

**The server's chat agent** (pipeline `chat`) is used when all of these hold:

- the server is on this machine (`localhost` or this host's name), so it can read your workspace;
- the server is ai v3.29 or newer (API level 5);
- the device is paired;
- no images are attached.

It is one agent, `JARVIS`, with read-only tools: files, the project's knowledge, long-term memory
and the web. It writes nothing; changes come back as patches in its answer that you *Apply*. Your
persona is passed as `system_prompt`, and follow-up questions continue the same agent session.

**The local chat** answers otherwise: the model is asked directly
(`/api/v1/chat/completions`), and the extension runs read-only tools for it inside the workspace —
`list_dir`, `read_file`, `smart_search` (regex in names and contents) and `grep_file` — up to 8
rounds per question.

When the chat agent was tried and couldn't take the question, the reply says why ("Answered without
the chat agent (…)"):

| Server answer | What the extension does |
|---|---|
| 400 (folder can't be opened), 401/403 (not paired), 404 (no `chat` pipeline) | Local chat, and stops trying the chat agent until the connection is checked again (pairing, settings change, reload). |
| 409 on ai v3.30+ | Shows the error. Up to `SERVER_AGENT_MAX_RUNS` runs (default 2) go at once; a 409 means they are all busy, another model was asked for, or this conversation's run is still going. The local chat would be refused too while runs go. |
| 409 on older servers | Local chat (only one agent run at a time there). |

Force one engine with `jarvis.chatEngine`: `agents` (errors instead of falling back) or `local`.

## 6. Agent mode

Switch the mode pill to **Agent**. The Jarvis agents (the same pipelines as `ai agent` and the web
UI) work in the open workspace folder with their full tools.

- **Pipeline:** always the server's default one (Chat mode always uses `chat`). Other pipelines
  are reached with their slash command (`/plan`, `/knowledge`; section 5).
- **Approvals:** risky tools (`write_file`, `execute_command`, …) show a card with a preview and
  **Allow / Always / Deny**. Nothing runs without your answer; the server denies after 10 minutes.
- Agent turns of a conversation continue the same agent session; **Stop** cancels the run on the
  server.
- Agents run where the server runs: use a relay on this machine to work on your files (section 1).

## 7. Changing code

Finished replies get **Apply / Insert / Copy** on each code block.

- *Apply* opens a diff; accept with ✓ in the diff title bar (or the notification), reject with ✗.
  Changes are applied unsaved, so Ctrl+Z undoes them.
- For existing files Jarvis answers with SEARCH/REPLACE **patches** (```` ```patch src/utils.py ````),
  like the ai `patch_file` tool: exact match first, then ignoring indentation. Changes that don't
  match are listed and the rest still apply.
- A block with a path and lines (```` ```ts src/app.ts:10-20 ````) replaces those lines; a new path
  creates the file.
- A reply with two or more blocks that name a file gets **Apply all** under it: the diffs open one
  after another, each to accept or reject, and the button shows how many were applied. Several
  patches to the same file stack up, as each one reads the file when its turn comes.

## 8. Sessions, commit messages, status bar

**Sessions.** Every conversation is saved locally per workspace and as a server session (folder
`vscode`), identified by this extension's own client id. *Jarvis: Sessions* (history icon) lists
both; picking one continues it, also from another window. Unpaired, the server shows the extension
only its own sessions, and the trash button removes only the local copy. Conversations from before
v0.7 are converted when opened (their tool rounds fold into one reply).

**Commit message.** The Jarvis (robot) button in the Source Control title bar, or `/commit`, runs
the Jarvis `commit` task on the staged changes (all changes if nothing is staged) and writes the
message into the commit box. It uses your `~/Ai/user/task/commit.md` (or
`$AI_ASSISTANT_DIRECTORY`) and falls back to the template bundled from the ai project.

**Status bar.** *Jarvis* ● 🔑 37%: server health, the key when paired, and how full the context of the last request was.
Click it to open the chat. It is checked every `jarvis.healthIntervalSeconds`.

## Settings

| Setting | Default | |
|---|---|---|
| `jarvis.serverUrl` | `http://localhost:9999` | Brain Server or relay URL |
| `jarvis.model` | `""` | Model config key (empty = the server's loaded/default model) |
| `jarvis.persona` | `""` | Server system prompt used as persona, e.g. `system-prompt/agents/jarvis` |
| `jarvis.chatEngine` | `auto` | Who answers in Chat mode: `auto`, `agents` or `local` |
| `jarvis.healthIntervalSeconds` | `30` | Status bar check interval |

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Red error icon on *Jarvis* in the status bar | The server isn't reachable at `jarvis.serverUrl`, or this machine isn't in `SERVER_TRUSTED_NETWORKS`. *Jarvis: Check Server Connection* shows the error. |
| Replies say "Answered without the chat agent (…)" | Read the reason: usually not paired, or the server is on another machine. Point `jarvis.serverUrl` at a local relay and pair. |
| "N agent runs are already in progress" | All `SERVER_AGENT_MAX_RUNS` runs are busy (web UI, other windows). Wait, stop one, or raise the setting on the server. |
| Agent edits the wrong machine's files | `jarvis.serverUrl` points at the Brain; use a relay on this machine. |
| The model is swapped or reloaded | Leave `jarvis.model` empty to use the loaded model, or pick one of the models the server keeps loaded (ai API level 12 keeps several, `SERVER_MAX_LOADED_MODELS`); a model that would unload one agent runs are using is refused. |
| Slow answers | Agent runs and the chat share one model and take turns on it; a knowledge build on the GPU machine also slows it. |

## 9. Develop

```bash
npm install
npm run build        # or: npm run watch
# F5 in VS Code → "Run Jarvis Extension"
npm run typecheck
npm run package      # → jarvis-vscode-<version>.vsix
```

Layout:

| Path | What |
|---|---|
| `src/extension.ts` | activation, status bar, commands |
| `src/chat/ChatViewProvider.ts` | conversation, engine choice, local tool loop, slash commands, personas, history |
| `src/chat/agent.ts` | agent runs over SSE: phase, steps, live answer, permission cards, cancel |
| `src/api/client.ts` | Brain Server client (health, models, chat stream, agent runs) |
| `src/auth.ts` | pairing, token in secret storage |
| `src/history.ts` | conversations, transcript format and migration |
| `src/tools.ts`, `src/patch.ts`, `src/edits.ts`, `src/chat/apply.ts` | local tools, SEARCH/REPLACE patches, diffs |
| `src/commit.ts` | commit-message task |
| `webview/chat.js`, `media/chat.css` | the panel (bundled with highlight.js into `dist/webview.js`) |

The server API is documented in the ai project, `guide/07-server.md`.
