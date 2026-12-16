/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from "vitest";
import { DAPI_WIRE } from "@diffusionstudio/dapi";

import type { Handlers, InternalHandlers, ToolContext } from "./handler";

const { request, guard } = vi.hoisted(() => ({
  request: vi.fn(),
  guard: vi.fn(async (run: () => Promise<unknown>) => run()),
}));

vi.mock("@/lib/tauri-desktop", () => ({ isTauriDesktop: () => true, tauriProjectRequest: request }));
vi.mock("@/projects/pending", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/projects/pending")>(),
  withTauriProjectSwitch: guard,
}));

async function setup(handlers: Partial<Handlers & InternalHandlers>, session?: ToolContext["session"]) {
  vi.resetModules();
  const listeners = new Map<string, (data: unknown) => void>();
  const send = vi.fn();
  vi.stubGlobal("window", {
    desktop: { send, on: (channel: string, receive: (data: unknown) => void) => listeners.set(channel, receive) },
    setTimeout: vi.fn(),
  });
  const { toolBridge } = await import("./bridge");
  toolBridge.register(handlers as Handlers & InternalHandlers, (signal) => ({ signal, session } as ToolContext));
  return { send, emit: (channel: string, data: unknown) => listeners.get(channel)!(data) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("drains the project before requesting a native DAPI handoff", async () => {
  const { emit, send } = await setup({});
  request.mockResolvedValueOnce(null);
  emit(DAPI_WIRE.CALL, { id: "one", tool: "open", args: { dir: "/project" } });
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith("dapi:open", ["one", "/project"]));
  expect(guard).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalledWith(DAPI_WIRE.REPLY, expect.anything());
});

it("keeps MCP export pending through the renderer task", async () => {
  const result = Promise.withResolvers<Awaited<ReturnType<Handlers["export"]>> & { bytes: Uint8Array }>();
  const exportScene = vi.fn(() => result.promise);
  const { emit, send } = await setup({ export: exportScene });
  const { settleTauriOperations } = await import("@/projects/pending");
  emit(DAPI_WIRE.CALL, { id: "export", tool: "export", args: {} });
  const drained = vi.fn();
  const drain = settleTauriOperations().then(drained);
  await vi.waitFor(() => expect(exportScene).toHaveBeenCalledOnce());
  expect(drained).not.toHaveBeenCalled();
  result.resolve({ path: "", width: 1, height: 1, duration: 1, size: 1, config: {}, bytes: Uint8Array.of(1) });
  await drain;
  expect(send).toHaveBeenCalledWith(DAPI_WIRE.REPLY, {
    id: "export", ok: true, data: { id: "export", size: expect.any(Number) },
  });
});

it("drops a canceled renderer call and its staged media", async () => {
  const png = new Uint8Array(12000).fill(42);
  const delayed = Promise.withResolvers<{ png: Uint8Array; silences: [] }>();
  const waveform = vi.fn().mockResolvedValueOnce({ png, silences: [] }).mockReturnValueOnce(delayed.promise);
  const { emit, send } = await setup({ waveform });
  emit(DAPI_WIRE.CALL, { id: "first", tool: "waveform", args: { path: "voice.wav" } });
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(DAPI_WIRE.REPLY, {
    id: "first", ok: true, data: { id: "first", size: expect.any(Number) },
  }));
  emit(DAPI_WIRE.CALL, { id: "chunk", tool: "media:read", args: { id: "first", offset: 0 } });
  expect(send.mock.lastCall?.[1].data).toHaveLength(8192);
  emit(DAPI_WIRE.CANCEL, { id: "first" });
  emit(DAPI_WIRE.CALL, { id: "late", tool: "media:read", args: { id: "first", offset: 8192 } });
  expect(send.mock.lastCall?.[1]).toMatchObject({ id: "late", ok: false });
  emit(DAPI_WIRE.CALL, { id: "second", tool: "waveform", args: { path: "voice.wav" } });
  emit(DAPI_WIRE.CANCEL, { id: "second" });
  delayed.resolve({ png, silences: [] });
  await delayed.promise;
  expect(send).not.toHaveBeenCalledWith(DAPI_WIRE.REPLY, expect.objectContaining({ id: "second" }));
});

it("keeps a surrogate pair together at the audio transfer chunk boundary", async () => {
  const result = "a".repeat(8191 - '{"result":"'.length) + "😀";
  const json = JSON.stringify({ result });
  const { emit, send } = await setup({ listen: vi.fn(async () => ({ result })) });
  emit(DAPI_WIRE.CALL, { id: "audio", tool: "listen", args: { path: "voice.wav" } });
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]).toMatchObject({
    id: "audio", ok: true, data: { id: "audio", size: json.length },
  }));
  emit(DAPI_WIRE.CALL, { id: "first", tool: "media:read", args: { id: "audio", offset: 0 } });
  expect(send.mock.lastCall?.[1].data).toBe(json.slice(0, 8191));
  emit(DAPI_WIRE.CALL, { id: "second", tool: "media:read", args: { id: "audio", offset: 8191 } });
  expect(send.mock.lastCall?.[1].data).toBe('😀"}');
});

it("binds BYOK media to the original project and requires ordered chunks", async () => {
  let projectId = "replacement";
  const session = () => ({ project: { dir: () => "/project", id: () => projectId } }) as ReturnType<ToolContext["session"]>;
  const byok_import = vi.fn(async () => []);
  const { emit, send } = await setup({ byok_import }, session);
  const metadata = { projectDir: "/project", projectId: "original", jobId: "byok:fixture" };
  const transfer = "native-transfer";
  const files = [{ filename: "result.png", mediaType: "image/png", size: 3 }];
  const deliver = (id: string, tool: string, args: Record<string, unknown>) =>
    emit(DAPI_WIRE.CALL, { id, tool, args: { transfer, ...args } });

  deliver("wrong-project", "byok:import-start", { metadata, files });
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]).toMatchObject({ id: "wrong-project", ok: false }));
  projectId = "original";
  deliver("start", "byok:import-start", { metadata, files });
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]).toMatchObject({ id: "start", ok: true }));
  deliver("wrong-offset", "byok:import-chunk", { index: 0, offset: 1, bytes: "AQID" });
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]).toMatchObject({ id: "wrong-offset", ok: false }));
  deliver("chunk", "byok:import-chunk", { index: 0, offset: 0, bytes: "AQID" });
  await vi.waitFor(() => expect(send.mock.lastCall?.[1]).toMatchObject({ id: "chunk", ok: true }));
  deliver("finish", "byok:import-finish", {});
  await vi.waitFor(() => expect(byok_import).toHaveBeenCalledWith({
    ...metadata, files: [{ filename: "result.png", mediaType: "image/png", bytes: Uint8Array.of(1, 2, 3) }],
  }, expect.anything()));
});
