## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| **commit** | [src/commit.ts](/src/commit.ts) |

This component is responsible for orchestrating the process of generating a commit message for a Git repository using an external AI client. It handles the retrieval of the necessary Git differences, fetches a standardized commit message template, and then streams the combined context (template + diff) to the AI model for generation.

It serves as a high-level service layer within the application, bridging the local Git state (via the `vscode.git` extension API) with the remote AI capabilities provided by the [JarvisClient](/src/api/client.md). It ensures that the generated message is clean and adheres to expected formatting before being returned to the caller.

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `pickRepository()` | Function | Attempts to identify the active Git repository, either based on an optional provided URI or by checking the active editor. Returns `undefined` if no repository is found. |
| `commitTemplate(extensionUri: vscode.Uri)` | Function | Reads the commit message template, prioritizing a user-specific file in the AI assistant directory, falling back to a bundled resource within the extension. |
| `generateCommitMessage(client: JarvisClient, extensionUri: vscode.Uri, opts: { repo?: GitRepository; model?: string; session?: SessionRef; signal?: AbortSignal; onToken?: (text: string) => void }): Promise<CommitResult>` | Function | Generates the commit message by fetching the diff, loading the template, and streaming the prompt to the AI client. |
| `cleanMessage(text: string): string` | Function | Post-processes the raw text output from the AI model, removing common artifacts like `<think>` blocks and code fences. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The `generateCommitMessage` function first determines the relevant Git repository. It then calculates the difference (`diff`) between staged and unstaged changes. If changes exist, it loads the commit template using `commitTemplate`. Finally, it constructs a prompt combining the template and the diff, which is streamed to the `JarvisClient` for processing.
- **Side Effects:** Reads from the filesystem (to load templates), interacts with the VS Code API (to access Git repositories and active editors), and communicates with an external AI service via `JarvisClient`.
- **Error Handling:** Throws an error if no Git repository is found or if no changes are detected in the repository. The `commitTemplate` function uses a `try...catch` block to handle file reading failures, falling back to a bundled resource.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- `AI_ASSISTANT_DIRECTORY` — Specifies the root directory for user-specific AI configuration files. Defaults to `~/Ai`.

**Module Dependencies:**
- **Standard/External:** `fs`, `os`, `path`, `vscode`
- **Internal:** [JarvisClient](/src/api/client.md), [SessionRef](/src/api/client.md)
