## 1. Overview & Purpose
| Component | Source File |
| :--- | :--- |
| AuthStore | /src/auth.ts |

This component, `AuthStore`, is responsible for managing the authentication state between the VS Code extension and a remote Jarvis server. Its primary responsibility is securely storing, retrieving, and synchronizing the access token required to unlock agent capabilities and knowledge sessions for specific server URLs.

It functions as a central service layer within the application architecture. It interfaces with `vscode.SecretStorage` for persistent, secure storage of tokens, and it orchestrates the pairing process by utilizing the `JarvisClient` to initiate and complete the handshake with the remote server, as detailed in [src/api/client.md](/src/api/client.md).

## 2. Public API & Interfaces
| Entity | Type | Description |
| :--- | :--- | :--- |
| `AuthStore` | Class | Manages token lifecycle, pairing, and unpairing for Jarvis servers. |
| `onDidChange` | EventEmitter | An event emitter that fires whenever the stored token for any URL is successfully set or updated. |
| `load(url: string): Promise<string \| undefined>` | Method | Loads the stored token for a given server URL from the secret storage into the internal cache. |
| `tokenSync(url: string): string \| undefined` | Method | Retrieves the currently cached token for a specific server URL. |
| `set(url: string, token: string \| undefined): Promise<void>` | Method | Stores or deletes the token for a given URL in the secret storage and updates the cache, firing the `onDidChange` event if a change occurs. |
| `pair(url: string, clientId: string): Promise<boolean>` | Method | Initiates and completes the device pairing process with the Jarvis server, prompting the user for a verification code. |
| `unpair(url: string, clientId: string): Promise<void>` | Method | Revokes the existing token on the server and clears the local storage for the specified URL. |
| `dispose(): void` | Method | Cleans up internal resources, specifically disposing of the `onDidChange` event emitter. |

## 3. Implementation Details & Side Effects
- **Core Logic:** The `AuthStore` maintains an in-memory cache (`Map`) synchronized with persistent storage (`vscode.SecretStorage`). The `pair` method implements a retry loop (up to 5 attempts) to handle user input for the pairing code, communicating with the remote server via `JarvisClient`. The `unpair` method attempts to log out the device on the server before clearing local state.
- **Side Effects:** Interacts with the filesystem/OS via `os.hostname()` for identification during pairing. Interacts heavily with the VS Code API (`vscode.SecretStorage`, `vscode.window.showInputBox`, etc.) for persistence and user interaction.
- **Error Handling:** The `pair` method catches errors during pairing attempts. It specifically checks for a `401` status code to trigger a warning and retry, otherwise, it reports a general failure. The `unpair` method uses a broad `try...catch` block to gracefully handle scenarios where the server might be offline or the token already expired during the logout attempt.

## 4. Dependencies & Configuration
**Environment & Configuration:**
- None

**Module Dependencies:**
- **Standard/External:** `os`, `vscode`
- **Internal:** [src/api/client.ts](/src/api/client.ts)
