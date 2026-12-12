/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CredentialVault } from "./vault";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

function fakeStorage(available = true, backend = "gnome_libsecret") {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: vi.fn((value: string) => Buffer.from(value)),
    decryptString: vi.fn((value: Buffer) => value.toString()),
  };
}

async function setup(storage = fakeStorage()) {
  const dir = await mkdtemp(join(tmpdir(), "diffusion-vault-"));
  dirs.push(dir);
  const path = join(dir, "vault.json");
  return { path, storage, vault: new CredentialVault(path, storage, "linux") };
}

it.each([fakeStorage(false), fakeStorage(true, "basic_text"), fakeStorage(true, "unknown")])(
  "fails closed when no secure OS backend is available",
  async (storage) => {
    const { path, vault } = await setup(storage);
    expect((await vault.status()).storageAvailable).toBe(false);
    await expect(vault.save("google", "fixture")).rejects.toThrow("unavailable");
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(storage.encryptString).not.toHaveBeenCalled();
  },
);

it("persists lifecycle changes and keeps provider keys and agent access separate", async () => {
  const { path, storage, vault } = await setup();
  const googleKey = "fixture-google-key";
  const falKey = "fixture-fal-key";
  await Promise.all([vault.save("google", googleKey), vault.save("fal", falKey)]);
  expect(await vault.getCredential("google", "desktop")).toBe(googleKey);
  expect(await vault.getCredential("fal", "local-agent")).toBeNull();
  await vault.setAgentAccess("fal", true);
  expect(await vault.getCredential("google", "local-agent")).toBeNull();
  expect(await vault.getCredential("fal", "local-agent")).toBe(falKey);

  const stored = await readFile(path, "utf8");
  expect(JSON.parse(stored).version).toBe(1);
  expect(stored).not.toContain(googleKey);
  expect(stored).not.toContain(falKey);
  if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);

  await vault.enable("fal", false);
  await vault.save("fal", "replacement-fal-key");
  const reopened = new CredentialVault(path, storage, "linux");
  expect(await reopened.status()).toEqual({
    storageAvailable: true,
    providers: [
      { provider: "google", enabled: true, masked: "••••••••" },
      { provider: "fal", enabled: false, masked: "••••••••" },
    ],
    allowLocalAgents: { google: false, fal: true, elevenlabs: false, apple: false, openai: false, runway: false },
  });
  expect(await reopened.getCredential("fal", "local-agent")).toBeNull();
  await reopened.enable("fal", true);
  expect(await reopened.getCredential("fal", "local-agent")).toBe("replacement-fal-key");
  await reopened.remove("fal");
  await reopened.save("fal", falKey);
  expect(await reopened.getCredential("fal", "local-agent")).toBeNull();
  expect(await reopened.getCredential("google", "desktop")).toBe(googleKey);
});

it("rejects a ciphertext copied from another provider", async () => {
  const { path, vault } = await setup();
  await vault.save("google", "fixture-google-key");
  const state = JSON.parse(await readFile(path, "utf8"));
  state.providers.fal = state.providers.google;
  await writeFile(path, JSON.stringify(state));
  await expect(vault.getCredential("fal", "desktop")).rejects.toThrow("Could not decrypt credential");
});

it("redacts storage errors and preserves the previous entry after a failed update", async () => {
  const { vault, storage } = await setup();
  await vault.save("google", "original-fixture");
  storage.encryptString.mockImplementationOnce(() => { throw new Error("OS error with secret content"); });
  await expect(vault.save("google", "new-fixture")).rejects.toThrow(/^Could not encrypt credential$/);
  await expect(vault.getCredential("google", "desktop")).resolves.toBe("original-fixture");
  await expect(vault.save("google", "\r\nnew-fixture")).rejects.toThrow("Invalid credential");
  await expect(vault.save("google", "new-fixture")).resolves.toMatchObject({ provider: "google" });
});

it("fails closed if the stored agent opt-in is edited outside management IPC", async () => {
  const { path, vault } = await setup();
  await vault.save("fal", "fixture-fal-key");
  const state = JSON.parse(await readFile(path, "utf8"));
  state.providers.fal.allowLocalAgents = true;
  await writeFile(path, JSON.stringify(state));
  await expect(vault.getCredential("fal", "local-agent")).rejects.toThrow("Could not decrypt credential");
  await expect(vault.save("fal", "replacement-fal-key")).rejects.toThrow("Could not decrypt credential");
});
