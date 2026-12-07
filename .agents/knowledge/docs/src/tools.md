## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| **tools** | [src/tools.ts](/src/tools.ts) |

This component provides a set of utility functions that allow an external model (like an LLM) to interact with the local development environment, specifically the VS Code workspace. Its primary responsibility is to expose read-only capabilities—such as listing directories, reading file contents, performing smart searches across files, and grepping for patterns within a single file—to the model via structured tool calls.

This file acts as the core service layer for environment interaction within the extension. It translates abstract tool calls into concrete filesystem and workspace operations, managing constraints like maximum file sizes and result counts. It interfaces with the workspace context, which is managed by the extension itself, and returns structured results that are then relayed back to the model via the `toolResultsMessage` function.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `ToolName` | Type | Union type defining the allowed names for tool calls: "read_file", "list_dir", "smart_search", "grep_file". |
| `ToolCall` | Interface | Defines a single tool invocation, containing the `name` of the tool and its `arg` string argument. |
| `ToolResult` | Interface | Defines the structured output returned after a tool call, including the original `call`, success status (`ok`), a short `label`, and the detailed `text` result. |
| `parseToolCalls` | Function | Parses a raw string reply from the model to extract an array of structured `ToolCall` objects. |
| `runTools` | Function | Executes an array of `ToolCall` objects sequentially, returning a promise that resolves to an array of `ToolResult` objects. |
| `toolResultsMessage` | Function | Formats an array of `ToolResult` objects into a single string message suitable for sending back to the model. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The component uses a dispatcher pattern within `runTools` to map `ToolName` strings to specific asynchronous functions (`readFile`, `listDir`, `smartSearch`, `grepFile`). Path resolution is handled by `resolveInWorkspace`, which strictly enforces that all operations remain within the currently open workspace folder. `smartSearch` uses regex matching against file names and content, while `grepFile` performs targeted pattern matching within a specified file, showing context lines.
- **Side Effects:** The code extensively interacts with the filesystem and VS Code workspace state. It reads files (`vscode.workspace.fs.readFile`), reads directory contents (`vscode.workspace.fs.readDirectory`), and accesses open editor content (`vscode.workspace.textDocuments`).
- **Error Handling:** `runTools` wraps each individual tool execution in a `try...catch` block, ensuring that a failure in one tool call does not halt the processing of subsequent calls. Specific functions throw errors if inputs are invalid (e.g., `resolveInWorkspace` throws if a path is outside the workspace) or if file operations fail (e.g., binary files detected).

## 4. Dependencies & Configuration
**Environment & Configuration:**
No environment variables or external configurations required.

**Module Dependencies:**
- **Standard/External:** `path`, `vscode`
- **Internal:** [src/tools.md](/src/tools.md)
