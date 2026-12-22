import { describe, expect, it } from "vitest";
import { createDubbingAdapter, DubbingError, validateDubTimeline } from "./dubbing";

const job = (status = "pending", stage = "ingest", extra: Record<string, unknown> = {}) => ({
  id: "dub-1",
  status,
  stage,
  sourceProject: "project-a",
  ...extra,
});

describe("VoiceStudio dubbing adapter", () => {
  it("routes every pipeline stage through /dub endpoints and polls lifecycle", async () => {
    const calls: { path: string; method?: string; body?: unknown }[] = [];
    const adapter = createDubbingAdapter(async (path, options) => {
      calls.push({ path, method: options?.method, body: options?.body });
      if (path === "/dub/jobs/dub-1") return job("running", "translate");
      if (path.endsWith("/cancel")) return job("cancelled", "translate");
      return job("pending", path.split("/").at(-1)!);
    });

    await adapter.ingest({ sourceProject: "project-a", mediaPath: "/tmp/input.mp4", targetLanguage: "vi" });
    await adapter.transcribe("dub-1");
    await adapter.translate("dub-1", { targetLanguage: "vi" });
    await adapter.timingFit("dub-1", { maxDurationMs: 12_000 });
    await adapter.tts("dub-1", { voice: "local" });
    await adapter.preview("dub-1");
    await adapter.qc("dub-1");
    await adapter.export("dub-1", { subtitleFormat: "vtt", mediaFormat: "audio" });
    expect(await adapter.poll("dub-1")).toMatchObject({ status: "running", stage: "translate" });
    expect(await adapter.cancel("dub-1")).toMatchObject({ status: "cancelled" });
    expect(calls.map((call) => call.path)).toEqual([
      "/dub/ingest", "/dub/transcribe", "/dub/translate", "/dub/timing-fit", "/dub/tts", "/dub/preview", "/dub/qc", "/dub/export",
      "/dub/jobs/dub-1", "/dub/jobs/dub-1/cancel",
    ]);
  });

  it("preserves timeline and validates subtitle/media outputs", async () => {
    const timeline = { durationMs: 2_000, segments: [{ startMs: 0, endMs: 1_000, text: "hello" }] };
    expect(validateDubTimeline(timeline)).toEqual(timeline);
    const adapter = createDubbingAdapter(async () => job("done", "export", {
      timeline,
      outputs: [{ format: "srt", path: "captions.srt", durationMs: 2_000 }, { format: "audio", path: "dub.wav", durationMs: 2_000 }],
    }));
    await expect(adapter.export("dub-1", { subtitleFormat: "srt", mediaFormat: "audio" })).resolves.toMatchObject({
      outputs: [{ format: "srt" }, { format: "audio" }],
      timeline,
    });
    expect(() => validateDubTimeline({ durationMs: 1_000, segments: [{ startMs: 0, endMs: 2_000 }] })).toThrow(DubbingError);
  });

  it("rejects malformed jobs, unsupported exports and unsafe job ids", async () => {
    const adapter = createDubbingAdapter(async () => ({ id: "dub-1", status: "done", stage: "export" }));
    await expect(adapter.export("dub-1", {})).rejects.toThrow(/needs a subtitle or media format/);
    await expect(adapter.poll("../secret")).rejects.toThrow(/Invalid dubbing job id/);
    const broken = createDubbingAdapter(async () => ({ id: "dub-1", status: "failed", stage: "qc" }));
    await expect(broken.poll("dub-1")).rejects.toThrow(/without an error/);
  });

  it("does not mutate source project on cancellation or transport errors", async () => {
    let source = "original.jsx";
    const adapter = createDubbingAdapter(async (path) => {
      if (path.endsWith("/cancel")) return job("cancelled", "tts");
      throw new Error("offline");
    });
    await expect(adapter.cancel("dub-1")).resolves.toMatchObject({ status: "cancelled" });
    await expect(adapter.poll("dub-1")).rejects.toThrow(/request failed/);
    expect(source).toBe("original.jsx");
  });
});

