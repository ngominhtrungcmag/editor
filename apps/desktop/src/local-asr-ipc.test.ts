/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAIN_CHANNELS } from "./main-channels";
import { registerLocalAsrIpc } from "./local-asr";

const trusted = vi.hoisted(() => ({ check: vi.fn(() => true) }));
vi.mock("./credentials/ipc", () => ({ trustedSender: trusted.check }));

function setup() {
  const handlers = new Map<string, (request: unknown, event: unknown) => unknown>();
  const service = {
    status: vi.fn(() => ({ available: true, engine: "whisper.cpp", helper: "/helper", model: "/model", device: "cpu" })),
    transcribe: vi.fn(async (request: unknown) => ({ request })),
    cancel: vi.fn(),
  };
  const contents = {} as never;
  registerLocalAsrIpc(
    { handle: (channel, handler) => handlers.set(channel, handler as never) },
    service as never,
    () => contents,
    "file:///Orbital.app/web/index.html",
  );
  const event = { sender: contents, senderFrame: { url: "file:///Orbital.app/web/index.html#/editor" } };
  return { handlers, service, event };
}

describe("local ASR IPC boundary", () => {
  beforeEach(() => trusted.check.mockReset().mockReturnValue(true));

  it("authorizes and validates all three local ASR channels", async () => {
    const { handlers, service, event } = setup();
    const status = await handlers.get(MAIN_CHANNELS.LOCAL_ASR_STATUS)!(undefined, event);
    expect(status).toMatchObject({ available: true, engine: "whisper.cpp" });

    const request = { bytes: new Uint8Array([1]), mediaType: "audio/wav", requestId: "req-1" };
    await handlers.get(MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE)!(request, event);
    expect(service.transcribe).toHaveBeenCalledWith(request);
    handlers.get(MAIN_CHANNELS.LOCAL_ASR_CANCEL)!({ requestId: "req-1" }, event);
    expect(service.cancel).toHaveBeenCalledWith("req-1");
  });

  it("rejects malformed payloads before touching the service", async () => {
    const { handlers, service, event } = setup();
    for (const payload of [null, {}, { bytes: [1], mediaType: "audio/wav" }, { bytes: new Uint8Array([1]) }]) {
      await expect(handlers.get(MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE)!(payload, event)).rejects.toThrow("Invalid local ASR request");
    }
    for (const payload of [undefined, null, {}, { requestId: "" }, { requestId: 1 }]) {
      expect(() => handlers.get(MAIN_CHANNELS.LOCAL_ASR_CANCEL)!(payload, event)).toThrow("Invalid local ASR cancellation request");
    }
    expect(service.transcribe).not.toHaveBeenCalled();
    expect(service.cancel).not.toHaveBeenCalled();
    expect(() => handlers.get(MAIN_CHANNELS.LOCAL_ASR_STATUS)!({}, event)).toThrow("Invalid local ASR status request");
  });

  it("rejects untrusted senders on every channel", async () => {
    const { handlers, event } = setup();
    trusted.check.mockReturnValue(false);
    expect(() => handlers.get(MAIN_CHANNELS.LOCAL_ASR_STATUS)!(undefined, event)).toThrow("Untrusted local ASR request");
    expect(() => handlers.get(MAIN_CHANNELS.LOCAL_ASR_CANCEL)!({ requestId: "req-1" }, event)).toThrow("Untrusted local ASR request");
    await expect(handlers.get(MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE)!(
      { bytes: new Uint8Array([1]), mediaType: "audio/wav" }, event,
    )).rejects.toThrow("Untrusted local ASR request");
  });
});
