/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProviderRegistry } from "@diffusionstudio/ai-providers";
import { byokCatalog } from "@diffusionstudio/dapi";
import { AppleAi, MAX_IMAGE_BYTES, registerAppleAiIpc } from "./apple-ai";
import { ByokGateway } from "./ai-providers/gateway";
import { CredentialVault } from "./credentials/vault";
import { MAIN_CHANNELS } from "./main-channels";

import type { IpcMainEvent } from "electron";
import type { ByokProvider } from "@diffusionstudio/dapi";
import type { Run } from "./apple-ai";

const STATUS = JSON.stringify({ macos: "26.0.0", speech: true, removeBackground: true, transcribe: true, upscale: true, upscaleFactors: [4] });
const appUrl = "file:///Applications/Diffusion%20Studio.app/web/index.html";
const helper = process.execPath; // any existing file: the helper is never really run
const wav = (): Buffer => {
  const bytes = Buffer.alloc(64);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(56, 4);
  bytes.write("WAVE", 8);
  return bytes;
};
const PNG = Buffer.from("png-bytes");

let tmp: string;
beforeEach(async () => { tmp = await mkdtemp(join(tmpdir(), "apple-ai-test-")); });
afterEach(() => rm(tmp, { recursive: true, force: true }));

/** A fake helper: answers status, and writes its --out file from `outputs`. */
function fakeRun(outputs: Partial<Record<string, Buffer | string>> = {}, status = STATUS) {
  const calls: string[][] = [];
  const run: Run = vi.fn(async (_file, args) => {
    calls.push(args);
    if (args[0] === "status") return { stdout: status };
    const out = args[args.indexOf("--out") + 1]!;
    await writeFile(out, outputs[args[0]!] ?? "");
    return { stdout: "{}" };
  });
  return { run, calls };
}
const ai = (run: Run, overrides: Partial<ConstructorParameters<typeof AppleAi>[0]> = {}) => new AppleAi({ helper, platform: "darwin", run, tmp, ...overrides });
const leftovers = async () => (await readdir(tmp)).filter((name) => name.startsWith("apple-ai-"));

describe("AppleAi", () => {
  it("asks the helper for status once per launch", async () => {
    const { run } = fakeRun();
    const apple = ai(run);
    expect(await apple.status()).toEqual({ supported: true, speech: true, removeBackground: true, transcribe: true, upscale: true, upscaleFactors: [4], macos: "26.0.0" });
    await apple.status();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reports upscale from the helper's status, and runs the upscale subcommand into a temp dir that is removed", async () => {
    const { run, calls } = fakeRun({ upscale: PNG });
    const apple = ai(run);
    expect(Buffer.from(await apple.upscale({ bytes: Buffer.from("img"), mediaType: "image/jpeg" }, 4)).toString()).toBe("png-bytes");
    expect(calls[1]!.slice(0, 1)).toEqual(["upscale"]);
    expect(calls[1]!.slice(2, 5)).toEqual([expect.stringMatching(/in\.jpg$/), "--scale", "4"]);
    expect(await leftovers()).toEqual([]);
    const old = fakeRun({}, JSON.stringify({ macos: "15.0.0", speech: true, removeBackground: true, transcribe: false }));
    const mac = ai(old.run);
    expect((await mac.status()).upscale).toBe(false);
    await expect(mac.upscale({ bytes: Buffer.from("img"), mediaType: "image/png" }, 4)).rejects.toMatchObject({ code: "unavailable" });
    await expect(apple.upscale({ bytes: Buffer.alloc(0), mediaType: "image/png" }, 4)).rejects.toMatchObject({ code: "invalid-input" });
    await expect(apple.upscale({ bytes: Buffer.from("x"), mediaType: "text/html" }, 4)).rejects.toMatchObject({ code: "invalid-input" });
    await expect(apple.upscale({ bytes: new Uint8Array(MAX_IMAGE_BYTES + 1), mediaType: "image/png" }, 4)).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("is unsupported off macOS, without the helper, or when the helper fails", async () => {
    const { run } = fakeRun();
    expect((await ai(run, { platform: "win32" }).status()).supported).toBe(false);
    expect((await ai(run, { helper: null }).status()).supported).toBe(false);
    expect((await ai(run, { helper: join(tmp, "missing") }).status()).supported).toBe(false);
    expect((await ai(vi.fn(async () => { throw new Error("boom"); })).status()).supported).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("speaks through temp files and removes them", async () => {
    const { run, calls } = fakeRun({ speak: wav() });
    const bytes = await ai(run).speak("Xin chào", "vi-VN");
    expect(Buffer.from(bytes).subarray(0, 4).toString()).toBe("RIFF");
    const args = calls.find((call) => call[0] === "speak")!;
    expect(args).toEqual(expect.arrayContaining(["--language", "vi-VN"]));
    expect(await leftovers()).toEqual([]);
  });

  it("maps helper failure, timeout and abort to provider errors, and still cleans up", async () => {
    const failing = (extra: object): Run => vi.fn(async (_f, args) => {
      if (args[0] === "status") return { stdout: STATUS };
      throw Object.assign(new Error("no voice"), extra);
    });
    await expect(ai(failing({})).speak("x", "en-US")).rejects.toMatchObject({ code: "request-failed" });
    await expect(ai(failing({ killed: true })).speak("x", "en-US")).rejects.toMatchObject({ code: "timeout" });
    await expect(ai(failing({ aborted: true })).speak("x", "en-US")).rejects.toMatchObject({ code: "aborted" });
    expect(await leftovers()).toEqual([]);
  });

  it("refuses a capability this Mac lacks, before touching disk or the helper", async () => {
    const { run, calls } = fakeRun({}, JSON.stringify({ macos: "14.0.0", speech: true, removeBackground: true, transcribe: false }));
    await expect(ai(run).transcribe(Buffer.from("a"), "audio/wav")).rejects.toMatchObject({ code: "unavailable" });
    expect(calls.map((call) => call[0])).toEqual(["status"]);
  });

  it("bounds and types its input", async () => {
    const { run } = fakeRun({ "remove-background": PNG });
    const apple = ai(run);
    await expect(apple.removeBackground(Buffer.alloc(0), "image/png")).rejects.toMatchObject({ code: "invalid-input" });
    await expect(apple.removeBackground(Buffer.from("x"), "text/html")).rejects.toMatchObject({ code: "invalid-input" });
    await expect(apple.removeBackground(new Uint8Array(MAX_IMAGE_BYTES + 1), "image/png")).rejects.toMatchObject({ code: "invalid-input" });
    await expect(apple.transcribe(Buffer.from("a"), "audio/wav", "en-US; rm -rf /")).rejects.toMatchObject({ code: "invalid-input" });
    expect(Buffer.from(await apple.removeBackground(Buffer.from("img"), "image/png")).toString()).toBe("png-bytes");
  });

  it("returns typed transcript segments", async () => {
    const json = JSON.stringify({ locale: "en-US", segments: [{ start: 0, end: 0.9, text: "Hello." }] });
    const { run, calls } = fakeRun({ transcribe: json });
    expect(await ai(run).transcribe(Buffer.from("a"), "audio/wav", "en-US")).toEqual({ locale: "en-US", segments: [{ start: 0, end: 0.9, text: "Hello." }] });
    expect(calls.find((call) => call[0] === "transcribe")).toEqual(expect.arrayContaining(["--locale", "en-US"]));
  });
});

describe("Apple adapter in the gateway", () => {
  const input = { model: byokCatalog.apple.models[0].id, prompt: "Hello", voice: "en-GB" };
  const target = async () => ({ kind: "library", projectDir: "/p", path: null }) as const;

  function setup(key: string | null, outputs: Partial<Record<string, Buffer>> = { speak: wav() }) {
    const { run } = fakeRun(outputs);
    const apple = ai(run);
    const importOutputs = vi.fn(async (request: { files: { filename: string }[]; projectDir: string }) => request.files.map((file) => ({ filename: file.filename, path: "/p/" + file.filename, src: file.filename })));
    const credential = vi.fn(async (_provider: ByokProvider, source: string) => (source === "desktop" ? key : null));
    const fetcher = vi.fn();
    const gateway = new ByokGateway({ registry: createProviderRegistry({ fetch: fetcher, appleSpeak: apple.speak }), credential, importOutputs: importOutputs as never });
    return { gateway, fetcher, importOutputs, run };
  }

  it("runs with no key once enabled, imports a wav, and never uses the network", async () => {
    const { gateway, fetcher, importOutputs } = setup("");
    const result = await gateway.submit({ provider: "apple", args: input, source: "desktop", target });
    expect(result.job).toMatchObject({ provider: "apple", status: "succeeded", id: expect.stringMatching(/^byok:/) });
    expect(importOutputs.mock.calls[0]![0].files[0]).toMatchObject({ filename: "speech.wav", mediaType: "audio/wav" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is refused with a clear reason while off, or when agent access is off", async () => {
    const off = setup(null);
    await expect(off.gateway.submit({ provider: "apple", args: input, source: "desktop", target })).rejects.toMatchObject({ reason: "no-credential", message: expect.stringContaining("is off") });
    expect(off.run).not.toHaveBeenCalled();
    const agent = setup("");
    await expect(agent.gateway.submit({ provider: "apple", args: input, source: "local-agent", target })).rejects.toMatchObject({ reason: "agent-access-off" });
  });

  it("rejects a helper result that is not a WAV", async () => {
    const { gateway } = setup("", { speak: Buffer.alloc(64) });
    await expect(gateway.submit({ provider: "apple", args: input, source: "desktop", target })).rejects.toBeTruthy();
  });
});

describe("keyless vault entry", () => {
  const storage = { isEncryptionAvailable: () => true, encryptString: vi.fn((v: string) => Buffer.from(v)), decryptString: (v: Buffer) => v.toString() };
  const vaultAt = (platform: NodeJS.Platform) => new CredentialVault(join(tmp, "vault.json"), storage, platform);

  it("is listed on macOS, enabled without a key, and never stores or returns one", async () => {
    const vault = vaultAt("darwin");
    expect((await vault.status()).providers).toContainEqual({ provider: "apple", enabled: false, masked: "" });
    expect(await vault.getCredential("apple", "desktop")).toBeNull();
    await vault.enable("apple", true);
    expect(await vault.getCredential("apple", "desktop")).toBe("");
    expect(await vault.getCredential("apple", "local-agent")).toBeNull();
    await vault.setAgentAccess("apple", true);
    expect(await vault.getCredential("apple", "local-agent")).toBe("");
    await expect(vault.save("apple", "key")).rejects.toThrow("Invalid credential");
    expect(storage.encryptString).not.toHaveBeenCalled();
    expect(await readFile(join(tmp, "vault.json"), "utf8")).toContain('"apple"');
    await vault.enable("apple", false);
    expect(await vault.getCredential("apple", "desktop")).toBeNull();
  });

  it("is absent and cannot be enabled off macOS", async () => {
    const vault = vaultAt("win32");
    expect((await vault.status()).providers.map((entry) => entry.provider)).not.toContain("apple");
    await expect(vault.enable("apple", true)).rejects.toThrow("not available");
  });
});

describe("Apple AI IPC", () => {
  function setup({ source = "byok", enabled = true, status = STATUS }: { source?: "cloud" | "byok"; enabled?: boolean; status?: string } = {}) {
    const { run, calls } = fakeRun({ "remove-background": PNG, transcribe: JSON.stringify({ locale: "en-US", segments: [] }) }, status);
    const mainFrame = { url: appUrl };
    const contents = { mainFrame };
    const handlers = new Map<string, (payload: unknown, event: IpcMainEvent) => unknown>();
    registerAppleAiIpc({ handle: (channel, handler) => { handlers.set(channel, handler as never); } }, ai(run), async () => enabled, () => source, () => contents as never, appUrl);
    return {
      calls,
      call: (channel: string, payload: unknown, frame: unknown = mainFrame, sender: unknown = contents) =>
        Promise.resolve().then(() => handlers.get(channel)!(payload, { sender, senderFrame: frame } as IpcMainEvent)),
    };
  }
  const { APPLE_AI_STATUS, APPLE_REMOVE_BACKGROUND, APPLE_TRANSCRIBE } = MAIN_CHANNELS;
  const image = { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" };
  const audio = { bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/wav" };

  it("reports status with the enabled flag, and runs both capabilities in BYOK mode", async () => {
    const { call } = setup();
    expect(await call(APPLE_AI_STATUS, undefined)).toEqual({ supported: true, enabled: true, speech: true, removeBackground: true, transcribe: true, upscale: true, upscaleFactors: [4], macos: "26.0.0" });
    expect(Buffer.from(((await call(APPLE_REMOVE_BACKGROUND, image)) as { bytes: Uint8Array }).bytes).toString()).toBe("png-bytes");
    expect(await call(APPLE_TRANSCRIBE, { ...audio, locale: "en-US" })).toEqual({ locale: "en-US", segments: [] });
  });

  it.each([APPLE_REMOVE_BACKGROUND, APPLE_TRANSCRIBE])("%s is refused in Cloud mode and while Apple is off, without running the helper", async (channel) => {
    const payload = channel === APPLE_TRANSCRIBE ? audio : image;
    const cloud = setup({ source: "cloud" });
    await expect(cloud.call(channel, payload)).rejects.toThrow("BYOK");
    const off = setup({ enabled: false });
    await expect(off.call(channel, payload)).rejects.toThrow("is off");
    expect(cloud.calls.length + off.calls.length).toBe(0);
  });

  it("is refused when this Mac lacks the capability", async () => {
    const { call, calls } = setup({ status: JSON.stringify({ macos: "13.0.0", speech: true, removeBackground: false, transcribe: false }) });
    await expect(call(APPLE_REMOVE_BACKGROUND, image)).rejects.toThrow("macOS version");
    await expect(call(APPLE_TRANSCRIBE, audio)).rejects.toThrow("macOS version");
    expect(calls.map((c) => c[0])).toEqual(["status"]);
  });

  it("is refused for an untrusted sender or frame, and for malformed requests", async () => {
    const { call, calls } = setup();
    for (const channel of [APPLE_AI_STATUS, APPLE_REMOVE_BACKGROUND, APPLE_TRANSCRIBE]) {
      await expect(call(channel, channel === APPLE_AI_STATUS ? undefined : image, { url: "https://evil.example/" })).rejects.toThrow("Untrusted");
      await expect(call(channel, channel === APPLE_AI_STATUS ? undefined : image, undefined, {})).rejects.toThrow("Untrusted");
    }
    await expect(call(APPLE_REMOVE_BACKGROUND, { bytes: "nope", mediaType: "image/png" })).rejects.toThrow("Invalid");
    await expect(call(APPLE_AI_STATUS, {})).rejects.toThrow("Invalid");
    expect(calls).toEqual([]);
  });
});
