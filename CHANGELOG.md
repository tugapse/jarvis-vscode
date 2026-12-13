# Changelog

## [v0.10.0] - 2026-12-13

### Features
- feat: Works with a Brain Server that keeps several models loaded (ai API level 12): the status bar tooltip and the model picker list every loaded model and the server's limit, and picking any loaded model (not only the one used last) starts without the cold-start wait

## [v0.9.2] - 2026-12-07

### Features
- feat: Apply all under a reply with two or more blocks that name a file: the diffs open one after another, each to accept or reject
- feat: /doc, /fix and the chat rules ask for one patch block per file, with one SEARCH/REPLACE pair per change, so a whole file is applied with one click

### Bug Fixes
- fix: Slash commands (and the buttons of a new chat) run in the selected mode: in Agent mode /fix, /doc… went to the chat agent while other prompts went to the agent
- fix: /fix and /doc in Chat mode no longer loop: the read-only chat agent tried to call patch_file until its step limit; it is now told to answer with patch blocks and stop. In Agent mode they edit each place once, then stop
- fix: Patch and code blocks get Apply / Insert when the model ends the reply without the closing fence (a patch only if its last change is complete)
- fix: An answered permission card shrinks to one line (its preview behind "Details") and closes as soon as the answer is sent, even if the server doesn't echo it

## [v0.9.1] - 2026-12-06

### Bug Fixes
- fix: The context bar shows up: its webview message shared the name `context` with the editor-context chip's, which took it first

## [v0.9.0] - 2026-12-06

### Features
- feat: Pipeline shortcuts as in the TUI: `/plan`, `/knowledge` (any server pipeline with a `command`) switch the conversation to that pipeline, with its own session, until × on its pill or `/new`
- feat: Context bar above the input, like the web UI's CTX gauge: context use of the last reply (agent run pressure and step, or local chat tokens over the window), orange from 70%, red from 90%, kept per conversation
- feat: `/compact`, as in the TUI: the server compresses the context of the conversation's session and consolidates long-term memory (needs ai v3.31)
- feat: The model list shows only the agent models (`models/agents/`)
- feat: No pipeline picker any more: Agent mode always uses the server's default pipeline (the `jarvis.agentPipeline` setting is gone)
- feat: The live phase line of agent replies shows what the agent is doing (its latest narration, e.g. "Checking requirements_dev.txt…") instead of a generic "writing…"; "writing the answer…" while the reply streams

### Bug Fixes
- fix: /tests asks for the test file as a code block with its path, so the read-only chat agent answers with the file instead of trying write_file

## [v0.8.1] - 2026-12-06

### Bug Fixes
- fix: With ai v3.30+ (API level 6, several agent runs at once) a 409 from the chat agent is shown as an error instead of falling back to the local chat, which the server would refuse too while runs go

### Documentation
- docs: Add the user guide (`docs/guide.md`) and shorten the README

## [v0.8.0] - 2026-12-06

### Features
- feat: Chat mode goes through the server's `chat` agent when the server runs on this machine (persona as `system_prompt`, answer streamed live, follow-ups in the same agent session); the local tool loop stays as the fallback (`jarvis.chatEngine`: auto, agents, local). Needs ai v3.29+

## [v0.7.0] - 2026-12-06

### Features
- feat: One reply UI for chat and agent mode: one message per question with a live phase line, a collapsible Steps list and the answer; older conversations are converted when opened

## [v0.6.1] - 2026-11-18

### Bug Fixes
- fix: Handle a Brain with no model loaded

## [v0.6.0] - 2026-11-18

### Features
- feat: Pairing (token in secret storage) and agent mode: pipelines in the open folder, live steps, Allow / Always / Deny approvals, Stop cancels on the server

## [v0.5.1] - 2026-11-18

### Bug Fixes
- fix: Request the loaded model instead of none, so the server no longer reloads the same weights

## [v0.5.0] - 2026-11-18

### Features
- feat: Save chats as Jarvis server sessions (folder `vscode`); *Jarvis: Sessions* lists server and local copies

## [v0.4.1] - 2026-11-18

### Features
- feat(ui): Model and persona move to compact selectors below the input

## [v0.4.0] - 2026-11-18

### Features
- feat: New chat UI (highlighting, headers, regenerate, tokens/s, tables, `<think>`), start screen, context chip, slash commands, personas, commit message from Source Control, history per workspace, context usage in the status bar

## [v0.3.0] - 2026-11-18

### Features
- feat: Apply chat code to files (diff with accept/reject), SEARCH/REPLACE patches and read-only workspace tools

## [v0.1.1] - 2026-11-17

### Features
- feat: First version: chat panel with streaming, model selector, editor context, *Explain Selection* / *Ask Jarvis…*
