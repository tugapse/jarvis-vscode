# Jarvis for VS Code

Chat with your [JARVIS AI](https://github.com/tugapse/ai) Brain Server from VS Code, and let its
agents work on your workspace. The extension is just another client of `ai server`, like the web UI.

**Full guide: [docs/guide.md](docs/guide.md)** (setup, chat engines, agents, troubleshooting).

## Features (v0.9)

- **One reply per question**, in Chat and Agent mode: live phase line, collapsible **Steps** with
  every tool used, the answer streamed as it is written, approval cards, model / time / tokens/s,
  Copy, Regenerate, Stop.
- **Chat through the server's chat agent** when the server runs on this machine (a relay): it reads
  the workspace, the project knowledge, memory and the web, keeps your persona, and continues the
  same agent session. Otherwise a local chat with the extension's own read-only tools answers.
- **Agent mode** (paired): the server's default pipeline works in the open folder, with **Allow /
  Always / Deny** for risky tools. The model picker lists the server's agent models only. Up to
  `SERVER_AGENT_MAX_RUNS` runs (default 2) go at once on ai v3.30+.
- **Changing code:** Apply / Insert / Copy on code blocks, Apply all for a reply's blocks, diffs with
  accept/reject, SEARCH/REPLACE patches.
- **Context** picker (selection, active file, visible editors), **slash commands** (`/explain`,
  `/fix`, `/doc`, `/tests`, `/review`, `/commit`, `/compact`, `/new`), personas, images for vision models.
- **Context bar** above the input (ctx %, agent step, tokens / window), as in the web UI; orange
  from 70 %, red from 90 %, when `/compact` helps.
- **Pipeline shortcuts** as in the TUI: `/plan` and `/knowledge` switch the conversation to that
  pipeline until you leave it (× on its pill).
- **Sessions** saved locally and on the server; **commit messages** from the Source Control title
  bar; server health and context usage in the status bar.

## Quick start

1. Run a Brain Server on the GPU machine (`ai server`) and, on this machine, a relay so agents
   work on your files: `ai server --relay http://gpu-box:9999`.
2. Install: `code --install-extension jarvis-vscode-0.9.1.vsix`.
3. Set `jarvis.serverUrl` to `http://localhost:9999` (the relay) and reload the window.
4. *Jarvis: Pair Device* and type the 6-digit code the server prints, for agents and the chat agent.

Without a relay, point `jarvis.serverUrl` at the Brain (`http://gpu-box:9999`): chat works with
the local tools, and agents work on the GPU machine's files. This machine must be in the server's
`SERVER_TRUSTED_NETWORKS` (LAN and Tailscale are trusted by default).

Requirements: ai v3.29+ for the chat agent, v3.30+ for several agent runs at once, v3.31+ for
`/plan`, `/knowledge` and `/compact`.

## Settings

| Setting | Default | |
|---|---|---|
| `jarvis.serverUrl` | `http://localhost:9999` | Brain Server or relay URL |
| `jarvis.model` | `""` | Model config key (empty = the server's loaded/default model) |
| `jarvis.persona` | `""` | Server system prompt used as persona, e.g. `system-prompt/agents/jarvis` |
| `jarvis.chatEngine` | `auto` | Who answers in Chat mode: `auto`, `agents` (the server's chat agent) or `local` (the extension's own tools) |
| `jarvis.healthIntervalSeconds` | `30` | Status bar check interval |

## Develop

```bash
npm install
npm run build        # or: npm run watch
# F5 in VS Code → "Run Jarvis Extension"
npm run typecheck
npm run package      # → jarvis-vscode-<version>.vsix
```

Code layout and how it works: [docs/guide.md § Develop](docs/guide.md#9-develop).
