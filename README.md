# Jarvis for VS Code

Chat with your [JARVIS AI](https://github.com/tugapse/ai) Brain Server from VS Code.
The extension is just another client of `ai server`, like jarvis-web.

## Features (v0.3)

- **Status bar:** `Jarvis ✓` / `Jarvis ✗`, checking `GET /api/health` every 30 s. Click it to open the chat.
- **Chat panel** (Jarvis icon in the Activity Bar): streaming answers, Markdown, code blocks with Copy, a Stop button, New Chat.
- **Model picker:** loadable configs from `GET /api/v1/model-configs`. "Server default" means whatever model the server has loaded.
- **Editor context:** *None*, *Active file / selection* (the selection, or the whole file if nothing is selected) or *Visible editors* (every editor shown in split views).
- **Apply code to files:** finished replies get **Apply** / **Insert** / **Copy** on each code block. *Apply* opens a diff of the file against Jarvis's version; accept with the ✓ in the diff title bar (or the notification), reject with ✗. Changes are applied unsaved, so Ctrl+Z undoes them. Jarvis is asked to put the target in the fence (```` ```ts src/app.ts:10-20 ````); without one, the block goes to the context it was given, or you pick the file. *Insert* puts the code at the cursor / over the selection.
- **Patches instead of whole files:** for existing files Jarvis answers with SEARCH/REPLACE blocks (```` ```patch src/utils.py ````), the same idea as the `patch_file` tool of the ai project. *Apply* patches the file's current text (exact match first, then ignoring indentation; each SEARCH must be unique) and shows the diff. Changes that don't match are listed; the rest still apply.
- **Reads your workspace on its own (read-only):** `list_dir`, `read_file`, `smart_search` (regex in file names and contents) and `grep_file`. Jarvis asks with a ```` ```tool ```` block; the extension runs it inside the workspace (never outside it), shows what it read, and sends the results back. Up to 8 rounds per question.
- **Commands** (editor right-click menu or Command Palette): `Jarvis: Explain Selection`, `Ask Jarvis…`, `Jarvis: Check Server Connection`.

## Settings

| Setting | Default | |
|---|---|---|
| `jarvis.serverUrl` | `http://localhost:9999` | Brain Server URL, e.g. `http://server-x:9999` |
| `jarvis.model` | `""` | Model config key (empty = server default) |
| `jarvis.healthIntervalSeconds` | `30` | Status bar check interval |

The machine running VS Code must be in the server's `SERVER_TRUSTED_NETWORKS`. LAN and Tailscale ranges are trusted by default.

## Develop

```bash
npm install
npm run build        # or: npm run watch
# F5 in VS Code → "Run Jarvis Extension"
npm run package      # → jarvis-vscode-<version>.vsix
code --install-extension jarvis-vscode-0.3.0.vsix
```
