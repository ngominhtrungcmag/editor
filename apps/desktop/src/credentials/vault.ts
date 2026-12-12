/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PROVIDER_IDS, isProviderId, providerCatalog } from "@diffusionstudio/ai-providers/catalog";
import type { ProviderId } from "@diffusionstudio/ai-providers/catalog";
import { tempPathFor } from "../atomic";

export type CredentialProvider = ProviderId;
export type CredentialSummary = {
  provider: CredentialProvider;
  enabled: boolean;
  masked: string;
};
export type CredentialStatus = {
  storageAvailable: boolean;
  providers: CredentialSummary[];
  allowLocalAgents: Record<CredentialProvider, boolean>;
};

type StoredCredential = { ciphertext: string; enabled: boolean; allowLocalAgents: boolean };
type VaultFile = { version: 1; providers: Partial<Record<CredentialProvider, StoredCredential>> };
type SecureStorage = {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

export const isCredentialProvider = isProviderId;

/** A keyless provider (on-device Apple) stores only its policy: no ciphertext, no key to mask. */
export const isKeyless = (provider: CredentialProvider): boolean => providerCatalog[provider].keyless;

function availableOn(provider: CredentialProvider, platform: NodeJS.Platform): boolean {
  const { platforms } = providerCatalog[provider] as { platforms?: readonly string[] };
  return !platforms || platforms.includes(platform);
}

function summarize(provider: CredentialProvider, entry: StoredCredential): CredentialSummary {
  return { provider, enabled: entry.enabled, masked: isKeyless(provider) ? "" : "••••••••" };
}

function credentialPrefix(provider: CredentialProvider, policy: Omit<StoredCredential, "ciphertext">): string {
  // Bind each key to its provider and policy before encrypting it.
  return `${provider}:${Number(policy.enabled)}:${Number(policy.allowLocalAgents)}:`;
}

// Both provider keys travel in HTTP headers.
function validKey(key: string): boolean {
  return key.length > 0 && key.length <= 1024 && !/[^\x21-\x7e]/.test(key);
}

function parseVault(contents: string): VaultFile {
  const file = JSON.parse(contents) as VaultFile;
  if (file?.version !== 1 || !file.providers || typeof file.providers !== "object" || Array.isArray(file.providers)) {
    throw new Error("Invalid credential vault");
  }
  for (const [provider, entry] of Object.entries(file.providers)) {
    if (!isCredentialProvider(provider) || !entry || typeof entry.ciphertext !== "string" ||
        (!entry.ciphertext && !isKeyless(provider)) || typeof entry.enabled !== "boolean" || typeof entry.allowLocalAgents !== "boolean") {
      throw new Error("Invalid credential vault");
    }
  }
  return file;
}

export class CredentialVault {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly path: string;
  private readonly storage: SecureStorage;
  private readonly platform: NodeJS.Platform;

  constructor(path: string, storage: SecureStorage, platform = process.platform) {
    this.path = path;
    this.storage = storage;
    this.platform = platform;
  }

  private storageAvailable(): boolean {
    try {
      if (!this.storage.isEncryptionAvailable()) return false;
      if (this.platform !== "linux") return true;
      const backend = this.storage.getSelectedStorageBackend?.();
      return backend === "gnome_libsecret" || backend === "kwallet" || backend === "kwallet5" || backend === "kwallet6";
    } catch {
      return false;
    }
  }

  private async load(): Promise<VaultFile> {
    try {
      return parseVault(await readFile(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, providers: {} };
      throw new Error("Could not read credential vault");
    }
  }

  private async persist(file: VaultFile): Promise<void> {
    const temp = tempPathFor(this.path);
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      await writeFile(temp, JSON.stringify(file), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") await unlink(temp).catch(() => {});
      throw new Error("Could not write credential vault");
    }
    try {
      await rename(temp, this.path);
    } catch {
      await unlink(temp).catch(() => {});
      throw new Error("Could not write credential vault");
    }
  }

  private update<T>(operation: (file: VaultFile) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const file = await this.load();
      const result = operation(file);
      await this.persist(file);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async status(): Promise<CredentialStatus> {
    await this.queue;
    const { providers } = await this.load();
    return {
      storageAvailable: this.storageAvailable(),
      providers: PROVIDER_IDS.flatMap((provider) => {
        const entry = providers[provider];
        if (entry) return [summarize(provider, entry)];
        // A keyless provider needs nothing saved, so it is always listed (off) where it can run.
        return isKeyless(provider) && availableOn(provider, this.platform) ? [{ provider, enabled: false, masked: "" }] : [];
      }),
      allowLocalAgents: Object.fromEntries(
        PROVIDER_IDS.map((provider) => [provider, providers[provider]?.allowLocalAgents ?? false]),
      ) as Record<CredentialProvider, boolean>,
    };
  }

  private encrypt(provider: CredentialProvider, key: string, policy: Omit<StoredCredential, "ciphertext">): StoredCredential {
    if (!this.storageAvailable()) throw new Error("Secure credential storage is unavailable");
    try {
      const ciphertext = this.storage.encryptString(`${credentialPrefix(provider, policy)}${key}`).toString("base64");
      return { ...policy, ciphertext };
    } catch {
      throw new Error("Could not encrypt credential");
    }
  }

  private decrypt(provider: CredentialProvider, entry: StoredCredential): string {
    if (!this.storageAvailable()) throw new Error("Secure credential storage is unavailable");
    try {
      const decrypted = this.storage.decryptString(Buffer.from(entry.ciphertext, "base64"));
      const prefix = credentialPrefix(provider, entry);
      const key = decrypted.slice(prefix.length);
      if (decrypted.startsWith(prefix) && validKey(key)) return key;
    } catch {
      // Do not expose OS encryption errors or credential contents.
    }
    throw new Error("Could not decrypt credential");
  }

  save(provider: CredentialProvider, key: string): Promise<CredentialSummary> {
    return this.update(({ providers }) => {
      if (isKeyless(provider) || !validKey(key)) throw new Error("Invalid credential");
      const previous = providers[provider];
      if (previous) this.decrypt(provider, previous);
      const entry = this.encrypt(provider, key, {
        enabled: previous?.enabled ?? true,
        allowLocalAgents: previous?.allowLocalAgents ?? false,
      });
      providers[provider] = entry;
      return summarize(provider, entry);
    });
  }

  private setPolicy(provider: CredentialProvider, policy: Partial<Omit<StoredCredential, "ciphertext">>): Promise<void> {
    return this.update(({ providers }) => {
      if (isKeyless(provider)) {
        if (!availableOn(provider, this.platform)) throw new Error("Provider is not available on this platform");
        const entry = (providers[provider] ??= { ciphertext: "", enabled: false, allowLocalAgents: false });
        Object.assign(entry, policy);
        return;
      }
      const entry = providers[provider];
      if (!entry) throw new Error("Credential is not configured");
      const { enabled, allowLocalAgents } = entry;
      providers[provider] = this.encrypt(provider, this.decrypt(provider, entry), { enabled, allowLocalAgents, ...policy });
    });
  }

  enable(provider: CredentialProvider, enabled: boolean): Promise<void> {
    return this.setPolicy(provider, { enabled });
  }

  remove(provider: CredentialProvider): Promise<void> {
    return this.update(({ providers }) => { delete providers[provider]; });
  }

  setAgentAccess(provider: CredentialProvider, allowed: boolean): Promise<void> {
    return this.setPolicy(provider, { allowLocalAgents: allowed });
  }

  async getCredential(provider: CredentialProvider, source: "desktop" | "local-agent"): Promise<string | null> {
    await this.queue;
    const entry = (await this.load()).providers[provider];
    if (!entry?.enabled || (source !== "desktop" && (source !== "local-agent" || !entry.allowLocalAgents))) return null;
    return isKeyless(provider) ? "" : this.decrypt(provider, entry);
  }
}
