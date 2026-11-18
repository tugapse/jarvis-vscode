import * as os from "os";
import * as vscode from "vscode";
import { JarvisClient } from "./api/client";

/**
 * Device pairing with a Jarvis server: the token is kept in VS Code's SecretStorage, one per
 * server URL, and sent as Bearer. Pairing unlocks agents, knowledge and all sessions.
 */
export class AuthStore {
  private cache = new Map<string, string | undefined>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  constructor(private readonly secrets: vscode.SecretStorage) {}

  private key(url: string): string {
    return `jarvis.token:${url.replace(/\/+$/, "")}`;
  }

  /** Loads the token for a URL into the cache (call before tokenSync). */
  async load(url: string): Promise<string | undefined> {
    const token = await this.secrets.get(this.key(url));
    this.cache.set(url, token);
    return token;
  }

  tokenSync(url: string): string | undefined {
    return this.cache.get(url);
  }

  async set(url: string, token: string | undefined): Promise<void> {
    if (token) await this.secrets.store(this.key(url), token);
    else await this.secrets.delete(this.key(url));
    this.cache.set(url, token);
    this.emitter.fire();
  }

  /**
   * Pairs with the server: it prints a 6-digit code in its own terminal (valid 2 minutes,
   * 5 attempts); the user types it here.
   */
  async pair(url: string, clientId: string): Promise<boolean> {
    const client = new JarvisClient(url, clientId);
    const name = `VS Code · ${os.hostname()}`;
    let pairing: { pairing_id: string; expires_in: number };
    try {
      pairing = await client.pairStart(name);
    } catch (err) {
      void vscode.window.showErrorMessage(`Jarvis: could not start pairing: ${(err as Error).message}`);
      return false;
    }
    for (let attempt = 1; attempt <= 5; attempt++) {
      const code = await vscode.window.showInputBox({
        title: `Pair "${name}" with ${url}`,
        prompt: `Type the 6-digit code the Jarvis server printed in its terminal (valid ${Math.round(pairing.expires_in / 60)} min).`,
        placeHolder: "123 456",
        ignoreFocusOut: true,
        validateInput: (v) => (/^\s*\d{3}\s?\d{3}\s*$/.test(v) ? undefined : "6 digits"),
      });
      if (!code) return false;
      try {
        const device = await client.pairFinish(pairing.pairing_id, code);
        if (!device.token) throw new Error("the server did not return a token");
        await this.set(url, device.token);
        void vscode.window.showInformationMessage(`Jarvis: paired as "${device.name}". Agents and knowledge are now available.`);
        return true;
      } catch (err) {
        const msg = (err as Error).message;
        if (/401/.test(msg) && attempt < 5) {
          void vscode.window.showWarningMessage("Jarvis: wrong code, try again.");
          continue;
        }
        void vscode.window.showErrorMessage(`Jarvis: pairing failed: ${msg}`);
        return false;
      }
    }
    return false;
  }

  /** Forgets the token here and revokes it on the server. */
  async unpair(url: string, clientId: string): Promise<void> {
    const token = this.tokenSync(url) ?? (await this.load(url));
    if (token) {
      try {
        await new JarvisClient(url, clientId, token).logout();
      } catch {
        /* the server may be offline or the token already expired */
      }
    }
    await this.set(url, undefined);
    void vscode.window.showInformationMessage("Jarvis: this device is no longer paired.");
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
