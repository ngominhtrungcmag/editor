/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CredentialVault } from "./credentials/vault";
import { OAuthTokenVault } from "./credentials/oauth-vault";
import { buildProjectSyncPayload } from "./sync/payload";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: vi.fn((value: string) => Buffer.from(value, "utf8")),
    decryptString: vi.fn((value: Buffer) => value.toString("utf8")),
  };
}

describe("clean profile boot and upgrade from previous version (S10-02)", () => {
  it("initializes clean CredentialVault and OAuthTokenVault profiles with empty defaults", async () => {
    const userData = await mkdtemp(join(tmpdir(), "orbital-clean-profile-"));
    tempDirs.push(userData);

    const storage = fakeSafeStorage();
    const credVault = new CredentialVault(join(userData, "vault.json"), storage, "linux");
    const oauthVault = new OAuthTokenVault(join(userData, "oauth.json"), storage, "linux");

    expect(await credVault.status()).toEqual({
      storageAvailable: true,
      providers: [],
      allowLocalAgents: {
        google: false,
        fal: false,
        elevenlabs: false,
        apple: false,
        openai: false,
        runway: false,
      },
    });
    expect(await oauthVault.getToken()).toBeNull();
    expect(await oauthVault.getSessionSummary()).toEqual({
      authenticated: false,
      storageAvailable: true,
      hasRefreshToken: false,
    });
  });

  it("preserves Diffusion Studio v1 credentials, OAuth session, and project files across upgrade", async () => {
    const userData = await mkdtemp(join(tmpdir(), "orbital-upgrade-profile-"));
    tempDirs.push(userData);

    const storage = fakeSafeStorage();
    const vaultPath = join(userData, "vault.json");
    const oauthPath = join(userData, "oauth.json");

    // Previous version writes credentials + OAuth session
    const legacyCreds = new CredentialVault(vaultPath, storage, "linux");
    await legacyCreds.save("google", "legacy-google-key");
    await legacyCreds.setAgentAccess("google", true);

    const legacyOAuth = new OAuthTokenVault(oauthPath, storage, "linux");
    await legacyOAuth.saveToken({
      accessToken: "legacy-access",
      refreshToken: "legacy-refresh",
      email: "creator@orbital.local",
      scope: "sync:read",
    });

    // Previous version project directory
    const projectDir = join(userData, "projects", "sample");
    await mkdir(join(projectDir, "assets"), { recursive: true });
    await writeFile(
      join(projectDir, "package.json"),
      JSON.stringify({ name: "sample", diffusion: { export: { Hero: { format: "mp4" } } } }),
      "utf8",
    );
    await writeFile(join(projectDir, "assets.yml"), "version: 1\nfolders: []\nassets: []\n", "utf8");
    await writeFile(join(projectDir, "index.tsx"), "export default () => null;\n", "utf8");

    // Upgraded Orbital Studio opens the same profile
    const upgradedCreds = new CredentialVault(vaultPath, storage, "linux");
    expect(await upgradedCreds.getCredential("google", "desktop")).toBe("legacy-google-key");
    expect(await upgradedCreds.getCredential("google", "local-agent")).toBe("legacy-google-key");

    const upgradedOAuth = new OAuthTokenVault(oauthPath, storage, "linux");
    expect(await upgradedOAuth.getSessionSummary()).toMatchObject({
      authenticated: true,
      email: "creator@orbital.local",
      hasRefreshToken: true,
    });
    expect(await upgradedOAuth.getToken()).toMatchObject({
      accessToken: "legacy-access",
      refreshToken: "legacy-refresh",
    });

    const pkgRaw = await readFile(join(projectDir, "package.json"), "utf8");
    const assetsRaw = await readFile(join(projectDir, "assets.yml"), "utf8");
    const entryRaw = await readFile(join(projectDir, "index.tsx"), "utf8");

    const syncPayload = buildProjectSyncPayload({
      projectId: "sample",
      displayName: "Sample",
      revision: 1,
      files: [
        { relativePath: "package.json", content: pkgRaw, sizeBytes: Buffer.byteLength(pkgRaw) },
        { relativePath: "assets.yml", content: assetsRaw, sizeBytes: Buffer.byteLength(assetsRaw) },
        { relativePath: "index.tsx", content: entryRaw, sizeBytes: Buffer.byteLength(entryRaw) },
      ],
    });
    expect(syncPayload.files.map((f) => f.relativePath)).toEqual([
      "assets.yml",
      "index.tsx",
      "package.json",
    ]);
  });
});
