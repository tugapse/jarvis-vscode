## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| JarvisClient | [src/api/client.ts](/src/api/client.ts) |

This component provides a comprehensive client interface for interacting with the Jarvis Brain Server. Its primary responsibility is to abstract the underlying HTTP communication, handling authentication, session management, agent execution, and data retrieval from the remote AI service. It allows developers to manage connections, check server health, and execute complex AI tasks like chat completion and agent runs.

This client serves as the primary service layer for external applications needing to communicate with the Jarvis Brain Server. It encapsulates various data structures, such as [Health](/src/api/client.md) and [AgentRunRequest](/src/api/client.md), and exposes methods to manage pairing, sessions, and model configurations. It acts as the bridge between the local application logic and the remote AI backend.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `Health` | Interface | Defines the structure for server health status, including model availability and relay information. |
| `ModelConfig` | Interface | Defines the configuration parameters for a specific AI model available on the server. |
| `ChatMessage` | Interface | Represents a single message turn in a chat conversation, including optional image data. |
| `PromptInfo` | Interface | Contains metadata about a specific prompt available on the server, including its name and path. |
| `Stats` | Interface | Holds usage statistics for the current session or agent run, such as token counts and usage percentage. |
| `SessionRef` | Interface | A reference object used to specify which existing session a new turn should be saved into. |
| `SessionInfo` | Interface | Provides metadata about a session, such as its ID, title, and last update time. |
| `SessionContent` | Interface | Holds the complete content and history of a specific chat session. |
| `ChatOptions` | Interface | Configuration options for streaming a chat completion, including model selection and session targeting. |
| `JarvisApiError` | Class | Custom error class used to wrap API-specific errors returned by the Brain Server, including HTTP status codes. |
| `PairedDevice` | Interface | Represents a device that has successfully paired with the Jarvis server, containing authentication tokens. |
| `Pipeline` | Interface | Describes an available agent pipeline, including its name, description, and associated command. |
| `AgentRunRequest` | Interface | The payload structure required to initiate a new agent run on the server. |
| `AgentEvent` | Interface | Represents a single event received during an agent run, typically streamed via SSE. |
| `JarvisClient` | Class | The main client class responsible for all API interactions with the Jarvis Brain Server. |
| `sseData` | Function | An asynchronous generator that parses a raw `ReadableStream` of Server-Sent Events (SSE) into discrete string data payloads. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The `JarvisClient` uses a private `request` method to handle all HTTP communication. This method constructs requests by setting necessary headers (like `Cookie` for `clientId` and `Authorization` for `token`) and manages request timeouts using `AbortSignal`. Methods like `agentRun` utilize `AsyncGenerator` to stream Server-Sent Events (SSE) from the server.
- **Side Effects:** The code interacts with the network via `fetch` for all API calls. It reads and writes to external state implicitly through HTTP requests (e.g., creating sessions, updating stats).
- **Error Handling:** The `request` method catches network errors, specifically checking for `AbortError`. If the HTTP response status is not `ok`, it calls `errorDetail` to parse the server's response body and throws a `JarvisApiError`, which includes the HTTP status code.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- None

**Module Dependencies:**
- **Standard/External:** `fetch`, `AbortSignal`, `Headers`, `ReadableStream`, `TextDecoder`
- **Internal:** [src/api/client.ts](/src/api/client.ts)
