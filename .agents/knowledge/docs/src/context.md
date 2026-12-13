## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| **ContextManager** | [src/context.ts](/src/context.ts) |

This component is responsible for gathering and structuring contextual information from the VS Code editor environment. It abstracts the complexity of determining what code snippets, entire files, or multiple visible editors should be passed to an external system (like an AI model) for processing. Its primary responsibility is to translate the current state of the editor(s) into a standardized `EditorContext` object.

This module acts as a core utility service within the application architecture. It provides functions to retrieve context based on specific modes—such as the currently active editor or all visible editors. It relies on the `EditTarget` structure defined in [src/edits.md](/src/edits.md) to specify where the extracted code should be placed or referenced.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `ContextMode` | Type | Defines the modes for context retrieval: "none", "active", or "visible". |
| `EditorContext` | Interface | Defines the structure for context data, including a human-readable label, the raw text content, and an array of code targets. |
| `selectionContext(editor?: vscode.TextEditor)` | Function | Generates an `EditorContext` based on the selection within a single provided editor, or the active editor if none is specified. |
| `activeEditorContext()` | Function | Returns the context for the currently active text editor, falling back to the entire file context if no selection is present. |
| `visibleEditorsContext()` | Function | Aggregates context from all visible and active text editors, respecting a total character budget. |
| `contextFor(mode: ContextMode)` | Function | A dispatcher function that returns the appropriate `EditorContext` based on the provided `ContextMode`. |
| `contextLabels()` | Function | Returns an object containing string labels summarizing the context for the active and visible editors, useful for UI display. |
| `relPath(uri: vscode.Uri)` | Function | Converts a VS Code URI into a relative path string usable within the workspace context. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The component uses several helper functions (`selectionContext`, `fileContext`) to parse editor state. `selectionContext` calculates the exact range of selected text. `visibleEditorsContext` iterates over active and visible editors, applying a character budget (`MAX_TOTAL_CHARS`) to ensure the payload remains manageable, prioritizing selections over full file dumps.
- **Side Effects:** Reads the state of the VS Code editor instance, including active editors, visible editors, document content, and selections.
- **Error Handling:** `selectionContext` returns `null` if no editor or if the editor has no selection. `activeEditorContext` uses the nullish coalescing operator (`??`) to fall back to `fileContext` if `selectionContext` returns null.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- None

**Module Dependencies:**
- **Standard/External:** `vscode`
- **Internal:** [src/edits.md](/src/edits.md)
