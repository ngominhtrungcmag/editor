/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuthTokenVault } from "./oauth-vault";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeSafeStorage(available = true, backend = "gnome_libsecret") {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: vi.fn((value: string) => {
      const buf = Buffer.from(value, "utf8");
      for (let i = 0; i < buf.length; i++) {
        buf[i] = buf[i]! ^ 0x5a;
      }
      return buf;
    }),
    decryptString: vi.fn((value: Buffer) => {
      const copy = Buffer.from(value);
      for (let i = 0; i < copy.length; i++) {
        copy[i] = copy[i]! ^ 0x5a;
      }
      return copy.toString("utf8");
    }),
  };
}

async function setup(storage = fakeSafeStorage(), platform: NodeJS.Platform = "linux") {
  const dir = await mkdtemp(join(tmpdir(), "orbital-oauth-vault-"));
  dirs.push(dir);
  const path = join(dir, "oauth.json");
  return { path, storage, vault: new OAuthTokenVault(path, storage, platform) };
}

describe("OAuthTokenVault (S9-01)", () => {
  it("encrypts tokens at rest with 0o600 permissions, redacts session summaries, and round-trips save/get/clear", async () => {
    const { path, storage, vault } = await setup();

    const accessToken = "oauth_access_secret_token_value";
    const refreshToken = "oauth_refresh_secret_token_value";

    const summary = await vault.saveToken({
      accessToken,
      refreshToken,
      expiresAt: 1_900_000_000,
      scope: "sync:read sync:write",
      accountId: "acct_123",
      email: "editor@orbital.local",
    });

    expect(summary).toEqual({
      authenticated: true,
      storageAvailable: true,
      hasRefreshToken: true,
      expiresAt: 1_900_000_000,
      scope: "sync:read sync:write",
      accountId: "acct_123",
      email: "editor@orbital.local",
    });
    expect(JSON.stringify(summary)).not.toContain(accessToken);
    expect(JSON.stringify(summary)).not.toContain(refreshToken);

    const diskRaw = await readFile(path, "utf8");
    expect(diskRaw).not.toContain(accessToken);
    expect(diskRaw).not.toContain(refreshToken);
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }

    const reopened = new OAuthTokenVault(path, storage, "linux");
    expect(await reopened.getSessionSummary()).toEqual(summary);
    expect(await reopened.getToken()).toEqual({
      accessToken,
      refreshToken,
      expiresAt: 1_900_000_000,
      scope: "sync:read sync:write",
      accountId: "acct_123",
      email: "editor@orbital.local",
    });

    await reopened.clearToken();
    expect(await reopened.getToken()).toBeNull();
    expect(await reopened.getSessionSummary()).toEqual({
      authenticated: false,
      storageAvailable: true,
      hasRefreshToken: false,
    });
  });

  it("refuses plaintext storage when safeStorage encryption is unavailable", async () => {
    const unavailableStorage = fakeSafeStorage(false);
    const { path, vault } = await setup(unavailableStorage, "darwin");

    expect(vault.storageAvailable()).toBe(false);
    await expect(
      vault.saveToken({ accessToken: "secret_token" }),
    ).rejects.toThrow("unavailable");

    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(unavailableStorage.encryptString).not.toHaveBeenCalled();

    const basicTextLinux = await setup(fakeSafeStorage(true, "basic_text"), "linux");
    expect(basicTextLinux.vault.storageAvailable()).toBe(false);
    await expect(
      basicTextLinux.vault.saveToken({ accessToken: "secret_token" }),
    ).rejects.toThrow("unavailable");
  });
});
