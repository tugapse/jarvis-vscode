## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| AgentTurnRunner | [src/chat/agent.ts](/src/chat/agent.ts) |

This component is responsible for orchestrating and managing a single, complete interaction cycle with an AI agent. Its primary responsibility is to consume a stream of events from the `JarvisClient` as the agent runs, translating these raw events into a coherent, user-facing narrative. It handles the complex state transitions, such as tracking model tokens, displaying tool execution steps, and managing user approval prompts.

This service acts as the core controller for the agent's execution flow. It takes an `AgentRunRequest` and a callback function (`post`) to push updates to the client interface. It integrates with the agent's history and context via imports like [ContextInfo](/../history.md) and [Step](/../history.md), ensuring that the resulting `AgentTurnResult` accurately reflects the entire interaction lifecycle.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `AgentTurnResult` | Interface | Defines the final output structure of an agent run, containing text, steps, session ID, reason, and performance statistics. |
| `runAgentTurn` | Function | Executes one full agent turn by streaming events from the client. It processes events to build the final result, handling text updates, step logging, and permission requests. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The function iterates over an asynchronous stream provided by `client.agentRun`. It maintains internal state variables (`text`, `live`, `tokens`, `task`, `answering`) to reconstruct the narrative. It uses a `PHASE` map to dynamically generate descriptive status messages based on the event type. Tool results and messages are processed to populate the `steps` array, which is then pushed via the `post` callback.
- **Side Effects:** Interacts with the external system via the `JarvisClient` stream. It calls the provided `post` function to mutate the external state/UI representation of the chat session.
- **Error Handling:** The loop breaks explicitly upon receiving a `"done"` event. The `stepLabel` function checks the status returned from tool results (`resultStatus`) against a set of `FAILED` statuses to determine if a step should be marked as failed (`ok: false`).

## 4. Dependencies & Configuration
**Environment & Configuration:**
No environment variables or external configurations required.

**Module Dependencies:**
- **Standard/External:** None.
- **Internal:** [JarvisClient](/../api/client.md), [AgentEvent](/../api/client.md), [AgentRunRequest](/../api/client.md), [ContextInfo](/../history.md), [Step](/../history.md).
