## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| **history** | [src/history.ts](/src/history.ts) |

This component is responsible for managing the persistence, structure, and transformation of conversation data within the application. Its primary responsibility is to define the data models for chat transcripts, conversation metadata, and context information, while also providing utilities to normalize legacy data formats into the current, standardized transcript structure.

It serves as a core data management service within the application architecture. It handles the lifecycle of conversations—creation, retrieval, saving, and removal—by interacting with the VS Code workspace state. It relies on data structures defined in [src/api/client.md](/src/api/client.md) for core message types.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `Step` | Interface | Defines a single step within an assistant's reply, including success status and a descriptive label. |
| `AssistantItem` | Interface | Represents a reply from the assistant, containing text, model information, and optional step details or agent run flags. |
| `TranscriptItem` | Type | A union type representing either a user message or an `AssistantItem`, forming the core unit of the conversation transcript. |
| `LegacyItem` | Type | A union type accommodating older transcript formats, which may include separate "tools" items. |
| `normalizeTranscript` | Function | Converts an array of `LegacyItem` (older format) into a standardized array of `TranscriptItem`. |
| `Conversation` | Interface | Defines the complete structure of a saved conversation, including history, transcript, and session identifiers. |
| `ContextInfo` | Interface | Describes the current context usage, such as token counts or agent pressure, displayed in the UI. |
| `ConversationStore` | Class | Manages the persistence layer for conversations, reading and writing to the VS Code workspace state. |
| `list` | Method | Retrieves all saved conversations, sorted by the most recently updated. |
| `get` | Method | Retrieves a specific conversation by ID, ensuring the transcript is normalized upon retrieval. |
| `save` | Method | Persists a `Conversation` object to the workspace state, respecting a maximum limit. |
| `remove` | Method | Deletes a conversation from the workspace state based on its ID. |
| `clear` | Method | Empties all saved conversations from the workspace state. |
| `newConversationId` | Function | Generates a unique identifier string for a new conversation. |
| `titleFrom` | Function | Generates a concise title string from a given block of text, truncating if necessary. |
| `conversationFromSession` | Function | Reconstructs a `Conversation` object from raw server session content, handling data translation. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The `normalizeTranscript` function iterates through a sequence of legacy items, aggregating tool results and concatenating text across multiple items to reconstruct a single, coherent `AssistantItem` reply. The `ConversationStore` manages state by reading and writing arrays of `Conversation` objects to the VS Code `Memento`.
- **Side Effects:** The `ConversationStore` class interacts with the VS Code environment via `vscode.Memento` to read and write persistent state to the workspace.
- **Error Handling:** The `get` method handles cases where a conversation ID is not found by returning `undefined`. The `save` method includes logic to prevent saving if the transcript is empty.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- No environment variables or external configurations required.

**Module Dependencies:**
- **Standard/External:** `vscode`
- **Internal:** [src/api/client.md](/src/api/client.md)
