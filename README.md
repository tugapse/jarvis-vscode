# Jarvis for VS Code

Chat with your [JARVIS AI](https://github.com/tugapse/ai) Brain Server from VS Code.
The extension is just another client of `ai server`, like jarvis-web.

## POC 1 — Chat

- **Status bar:** `Jarvis ✓` / `Jarvis ✗`, checking `GET /api/health` every 30 s. Click it to open the chat.
- **Chat panel** (Jarvis icon in the Activity Bar): streaming answers, Markdown, code blocks with Copy, a Stop button, New Chat.
- **Model picker:** loadable configs from `GET /api/v1/model-configs`. "Server default" means whatever model the server has loaded.
- **Editor context:** tick *Include active file / selection* to send the selection, or the whole active file if nothing is selected.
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
code --install-extension jarvis-vscode-0.1.1.vsix
```
