## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| **Prompts Configuration** | [src/chat/prompts.ts](/src/chat/prompts.ts) |

This component centralizes and defines the core system prompts, rules, and command definitions used by the AI assistant within the VS Code environment. Its primary responsibility is to instruct the underlying language model on its persona (Jarvis), the available capabilities (workspace tools), and the precise formatting required for interaction, such as tool invocation blocks and file patching syntax.

It serves as a critical configuration layer within the application's service architecture. By defining these immutable instructions, it dictates the behavior of the chat agent, ensuring consistent interaction patterns whether the agent is operating in a read-only chat mode or an autonomous agent mode, as detailed in the notes provided by [src/chat/prompts.ts](/src/chat/prompts.ts).

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `BASE_PROMPT` | Constant | The foundational persona definition for the AI assistant. |
| `RULES` | Constant | Detailed instructions on how the AI must interact with the workspace using available tools and how it must format file modifications. |
| `DEFAULT_SYSTEM_PROMPT` | Constant | The complete system prompt, combining the base persona with the operational rules. |
| `TOOLS_REMINDER` | Constant | A reminder string appended to prompts to keep the model aware of available workspace tools. |
| `EDIT_COMMANDS` | Set | A set containing slash commands that trigger file editing modes (`/fix`, `/doc`). |
| `CHAT_EDIT_NOTE` | Constant | Specific instructions for the chat mode, emphasizing read-only interaction and patch block usage. |
| `AGENT_EDIT_NOTE` | Constant | Specific instructions for the agent mode, enabling autonomous file modification. |
| `SLASH_PROMPTS` | Record | A map where keys are slash commands (e.g., `/explain`) and values are the descriptive text appended to the prompt. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The component primarily involves string concatenation and the initialization of a `Set` and a `Record` to structure configuration data. It combines several constant strings (`BASE_PROMPT`, `RULES`, etc.) into composite prompts (`DEFAULT_SYSTEM_PROMPT`).
- **Side Effects:** None. The component is purely declarative, defining constants and data structures.
- **Error Handling:** None.

## 4. Dependencies & Configuration
**Environment & Configuration:**
No environment variables or external configurations required.

**Module Dependencies:**
- **Standard/External:** None.
- **Internal:** None.
