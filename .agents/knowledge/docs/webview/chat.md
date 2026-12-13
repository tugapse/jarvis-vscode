## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| Jarvis Chat Webview | /webview/chat.js |

This component serves as the primary client-side interface for the Jarvis chat application within the VS Code webview environment. Its core responsibility is managing the user interaction loop: receiving user input, displaying conversational history, rendering complex AI responses (including code blocks, thoughts, and tool execution steps), and communicating state changes back to the backend extension via VS Code messaging.

It acts as the presentation and input controller for the entire chat experience. It integrates markdown rendering, syntax highlighting, and state persistence (via `vscode.getState()`) to provide a rich, interactive chat interface. It relies heavily on receiving structured messages from the backend to drive its rendering and state transitions, such as receiving `assistantStart` or `token` messages to build a live response.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `inline(s)` | Function | Escapes HTML entities and wraps selected text in `<code>` tags, applying basic markdown formatting (bold, italic, strikethrough, links). |
| `patchHtml(lines)` | Function | Processes lines of code to apply specific HTML markers (`SEARCH`, `REPLACE`) used for displaying diffs in patch mode. |
| `highlight(code, lang, final)` | Function | Highlights code snippets using `highlight.js` if the final rendering pass is requested; otherwise, it escapes the code. |
| `render(src, final)` | Function | Parses a raw string containing markdown and `<think>` blocks, rendering it into HTML. It manages collapsible thought blocks and generates "Apply" buttons for code blocks. |
| `markdown(src, final, nested)` | Function | Converts a string containing markdown syntax (headings, tables, lists, blockquotes) into HTML. |
| `addMessage(role, headHtml, bodyHtml)` | Function | Creates and appends a new message element to the chat history area, handling initial setup and scrolling. |
| `assistantMessage(o, bodyHtml)` | Function | Constructs a complete assistant message element, including the steps panel, based on the response object `o`. |
| `addStep(el, step)` | Function | Appends a single step (success or failure) to the steps panel of an existing assistant message element. |
| `finishSteps(el)` | Function | Finalizes the steps panel of a message, removing it if no steps were recorded, or updating the phase summary. |
| `fmtStats(s)` | Function | Formats performance statistics (time and tokens) into a readable string. |
| `shortName(key)` | Function | Extracts the base name from a path-like string (e.g., "other/gemma/gemma4-gguf" becomes "gemma4-gguf"). |
| `fillGrouped(sel, top, items)` | Function | Populates a `<select>` element with predefined top options, followed by grouped options derived from the `items` array. |
| `send(text, mode)` | Function | Sends the current input text and context mode to the backend via `vscode.postMessage`. |
| `showContext(c)` | Function | Updates the context bar UI element based on the provided context object `c`. |
| `renderAttachments()` | Function | Renders the list of image attachments currently held in the `images` array. |
| `showSlash()` | Function | Displays the slash command menu based on the current input value. |
| `hideSlash()` | Function | Hides the slash command menu. |
| `pickSlash(cmd)` | Function | Selects and executes a slash command, either by sending it or by pre-filling the input. |
| `handle(msg)` | Function | Central message dispatcher that processes incoming messages from the VS Code extension, triggering state updates and UI rendering. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The component operates as a reactive UI layer. It parses incoming JSON messages from the extension via `window.addEventListener("message")` and uses a large `switch` statement within `handle()` to determine the necessary UI update. Markdown rendering is handled by recursive parsing functions (`markdown`, `render`), which interpret structural elements like headings, tables, and code fences. Code blocks are specially processed to support patch/diff visualization.
- **Side Effects:** The code extensively interacts with the DOM (reading/writing to elements like `messages`, `input`, `contextChip`), uses `navigator.clipboard.writeText` for copying, and communicates asynchronously with the VS Code extension host via `vscode.postMessage` for sending user actions (e.g., "send", "apply", "regenerate"). It also reads and writes application state using `vscode.getState()`.
- **Error Handling:** The `highlight` function uses a `try...catch` block to gracefully fall back to escaped text if `highlight.js` fails to find a language definition. The `handle` function manages various error states received from the backend (e.g., `error` case) by displaying error messages in the chat.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- None

**Module Dependencies:**
- **Standard/External:** `highlight.js/lib/common`
- **Internal:** None
