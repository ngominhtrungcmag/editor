/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { tempPathFor } from "../atomic";

export type OAuthSafeStorage = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

export type OAuthTokenRecord = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scope?: string;
  accountId?: string;
  email?: string;
};

export type OAuthSessionSummary = {
  authenticated: boolean;
  storageAvailable: boolean;
  accountId?: string;
  email?: string;
  scope?: string;
  expiresAt?: number;
  hasRefreshToken: boolean;
};

type StoredOAuthSession = {
  ciphertext: string;
  hasRefreshToken: boolean;
  expiresAt?: number;
  scope?: string;
  accountId?: string;
  email?: string;
};

type OAuthVaultFile = {
  version: 1;
  session: StoredOAuthSession | null;
};

type EncryptedTokenPayload = {
  accessToken: string;
  refreshToken?: string;
};

function parseOAuthVault(contents: string): OAuthVaultFile {
  const file = JSON.parse(contents) as OAuthVaultFile;
  if (file?.version !== 1 || !("session" in file)) {
    throw new Error("Invalid OAuth token vault");
  }
  if (file.session !== null) {
    if (
      typeof file.session !== "object"
      || typeof file.session.ciphertext !== "string"
      || file.session.ciphertext.length === 0
      || typeof file.session.hasRefreshToken !== "boolean"
    ) {
      throw new Error("Invalid OAuth token vault");
    }
  }
  return file;
}

/**
 * Encrypted-at-rest OAuth token vault backed by Electron `safeStorage`
 * with atomic `0o600` persistence and redacted session summaries.
 */
export class OAuthTokenVault {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  private readonly storage: OAuthSafeStorage;
  private readonly platform: NodeJS.Platform;

  constructor(path: string, storage: OAuthSafeStorage, platform = process.platform) {
    this.path = path;
    this.storage = storage;
    this.platform = platform;
  }

  storageAvailable(): boolean {
    try {
      if (!this.storage.isEncryptionAvailable()) return false;
      if (this.platform !== "linux") return true;
      const backend = this.storage.getSelectedStorageBackend?.();
      return (
        backend === "gnome_libsecret"
        || backend === "kwallet"
        || backend === "kwallet5"
        || backend === "kwallet6"
      );
    } catch {
      return false;
    }
  }

  private async load(): Promise<OAuthVaultFile> {
    try {
      return parseOAuthVault(await readFile(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, session: null };
      }
      throw new Error("Could not read OAuth token vault");
    }
  }

  private async persist(file: OAuthVaultFile): Promise<void> {
    const temp = tempPathFor(this.path);
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      await writeFile(temp, JSON.stringify(file), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        await unlink(temp).catch(() => {});
      }
      throw new Error("Could not write OAuth token vault");
    }
    try {
      await rename(temp, this.path);
    } catch {
      await unlink(temp).catch(() => {});
      throw new Error("Could not write OAuth token vault");
    }
  }

  private update<T>(operation: (file: OAuthVaultFile) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const file = await this.load();
      const result = operation(file);
      await this.persist(file);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private summarize(session: StoredOAuthSession | null): OAuthSessionSummary {
    if (!session) {
      return {
        authenticated: false,
        storageAvailable: this.storageAvailable(),
        hasRefreshToken: false,
      };
    }
    return {
      authenticated: true,
      storageAvailable: this.storageAvailable(),
      hasRefreshToken: session.hasRefreshToken,
      ...(session.accountId !== undefined ? { accountId: session.accountId } : {}),
      ...(session.email !== undefined ? { email: session.email } : {}),
      ...(session.scope !== undefined ? { scope: session.scope } : {}),
      ...(session.expiresAt !== undefined ? { expiresAt: session.expiresAt } : {}),
    };
  }

  saveToken(token: OAuthTokenRecord): Promise<OAuthSessionSummary> {
    return this.update((file) => {
      if (typeof token.accessToken !== "string" || token.accessToken.trim().length === 0) {
        throw new Error("Invalid OAuth access token");
      }
      if (!this.storageAvailable()) {
        throw new Error("Secure OAuth token storage is unavailable");
      }

      const secretPayload: EncryptedTokenPayload = {
        accessToken: token.accessToken,
        ...(token.refreshToken !== undefined ? { refreshToken: token.refreshToken } : {}),
      };

      let ciphertext: string;
      try {
        ciphertext = this.storage.encryptString(JSON.stringify(secretPayload)).toString("base64");
      } catch {
        throw new Error("Could not encrypt OAuth token");
      }

      file.session = {
        ciphertext,
        hasRefreshToken: Boolean(token.refreshToken),
        ...(token.expiresAt !== undefined ? { expiresAt: token.expiresAt } : {}),
        ...(token.scope !== undefined ? { scope: token.scope } : {}),
        ...(token.accountId !== undefined ? { accountId: token.accountId } : {}),
        ...(token.email !== undefined ? { email: token.email } : {}),
      };

      return this.summarize(file.session);
    });
  }

  async getToken(): Promise<OAuthTokenRecord | null> {
    await this.queue;
    const { session } = await this.load();
    if (!session) return null;
    if (!this.storageAvailable()) {
      throw new Error("Secure OAuth token storage is unavailable");
    }

    let payload: EncryptedTokenPayload;
    try {
      const decrypted = this.storage.decryptString(Buffer.from(session.ciphertext, "base64"));
      payload = JSON.parse(decrypted) as EncryptedTokenPayload;
      if (typeof payload?.accessToken !== "string" || payload.accessToken.length === 0) {
        throw new Error("Invalid payload");
      }
    } catch {
      throw new Error("Could not decrypt OAuth token");
    }

    return {
      accessToken: payload.accessToken,
      ...(payload.refreshToken !== undefined ? { refreshToken: payload.refreshToken } : {}),
      ...(session.expiresAt !== undefined ? { expiresAt: session.expiresAt } : {}),
      ...(session.scope !== undefined ? { scope: session.scope } : {}),
      ...(session.accountId !== undefined ? { accountId: session.accountId } : {}),
      ...(session.email !== undefined ? { email: session.email } : {}),
    };
  }

  clearToken(): Promise<void> {
    return this.update((file) => {
      file.session = null;
    });
  }

  async getSessionSummary(): Promise<OAuthSessionSummary> {
    await this.queue;
    const { session } = await this.load();
    return this.summarize(session);
  }
}
