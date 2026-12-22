/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** Stages exposed by VoiceStudio's dubbing HTTP/MCP adapter. */
export const DUB_STAGES = ["ingest", "transcribe", "translate", "timing-fit", "tts", "preview", "qc", "export"] as const;
export type DubStage = (typeof DUB_STAGES)[number];
export type DubJobStatus = "pending" | "running" | "done" | "failed" | "cancelled";
export type DubSubtitleFormat = "srt" | "vtt" | "ass";
export type DubMediaFormat = "audio" | "video";

export type DubTimelineSegment = {
  startMs: number;
  endMs: number;
  text?: string;
  speaker?: string;
};

export type DubTimeline = {
  durationMs: number;
  segments: DubTimelineSegment[];
};

export type DubJob = {
  id: string;
  status: DubJobStatus;
  stage: DubStage;
  sourceProject?: string;
  timeline?: DubTimeline;
  outputs?: DubOutput[];
  error?: string;
};

export type DubOutput = {
  format: DubSubtitleFormat | DubMediaFormat;
  path?: string;
  mimeType?: string;
  durationMs?: number;
};

export type DubbingRequest = (path: string, options?: {
  method?: "GET" | "POST";
  body?: unknown;
  signal?: AbortSignal;
}) => Promise<unknown>;

export type DubbingAdapter = {
  ingest(input: { sourceProject: string; mediaPath: string; targetLanguage: string; timeline?: DubTimeline }): Promise<DubJob>;
  transcribe(jobId: string): Promise<DubJob>;
  translate(jobId: string, input?: { targetLanguage?: string }): Promise<DubJob>;
  timingFit(jobId: string, input?: { maxDurationMs?: number }): Promise<DubJob>;
  tts(jobId: string, input?: { voice?: string; model?: string }): Promise<DubJob>;
  preview(jobId: string): Promise<DubJob>;
  qc(jobId: string): Promise<DubJob>;
  export(jobId: string, input: { subtitleFormat?: DubSubtitleFormat; mediaFormat?: DubMediaFormat }): Promise<DubJob>;
  poll(jobId: string): Promise<DubJob>;
  cancel(jobId: string): Promise<DubJob>;
};

export class DubbingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DubbingError";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function status(value: unknown): DubJobStatus | undefined {
  return value === "pending" || value === "running" || value === "done" || value === "failed" || value === "cancelled" ? value : undefined;
}

function stage(value: unknown): DubStage | undefined {
  return (DUB_STAGES as readonly string[]).includes(String(value)) ? value as DubStage : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function timeline(value: unknown): DubTimeline | undefined {
  const data = record(value);
  const durationMs = nonNegative(data?.durationMs);
  const segments = data?.segments;
  if (durationMs === undefined || !Array.isArray(segments)) return undefined;
  const normalized: DubTimelineSegment[] = [];
  let previousEnd = 0;
  for (const item of segments) {
    const segment = record(item);
    const startMs = nonNegative(segment?.startMs);
    const endMs = nonNegative(segment?.endMs);
    if (startMs === undefined || endMs === undefined || endMs < startMs || startMs < previousEnd || endMs > durationMs) return undefined;
    normalized.push({
      startMs,
      endMs,
      ...(string(segment?.text) === undefined ? {} : { text: string(segment?.text) }),
      ...(string(segment?.speaker) === undefined ? {} : { speaker: string(segment?.speaker) }),
    });
    previousEnd = endMs;
  }
  return { durationMs, segments: normalized };
}

function output(value: unknown): DubOutput | undefined {
  const data = record(value);
  const format = data?.format;
  if (format !== "srt" && format !== "vtt" && format !== "ass" && format !== "audio" && format !== "video") return undefined;
  const durationMs = data?.durationMs === undefined ? undefined : nonNegative(data.durationMs);
  if (data?.durationMs !== undefined && durationMs === undefined) return undefined;
  return {
    format,
    ...(string(data?.path) === undefined ? {} : { path: string(data?.path) }),
    ...(string(data?.mimeType) === undefined ? {} : { mimeType: string(data?.mimeType) }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

function parseJob(value: unknown): DubJob {
  const data = record(value);
  const id = string(data?.id);
  const jobStatus = status(data?.status);
  const jobStage = stage(data?.stage);
  if (!id || !jobStatus || !jobStage) throw new DubbingError("VoiceStudio returned an invalid dubbing job");
  if (jobStatus === "failed" && !string(data?.error)) throw new DubbingError("VoiceStudio failed a dubbing job without an error message");
  const rawOutputs = data?.outputs;
  const outputs = rawOutputs === undefined ? undefined : Array.isArray(rawOutputs) ? rawOutputs.map(output) : undefined;
  if (rawOutputs !== undefined && (!outputs || outputs.some((item) => item === undefined))) throw new DubbingError("VoiceStudio returned invalid dubbing outputs");
  const parsedTimeline = timeline(data?.timeline);
  if (data?.timeline !== undefined && !parsedTimeline) throw new DubbingError("VoiceStudio returned a dubbing timeline that would change or exceed the source duration");
  return {
    id,
    status: jobStatus,
    stage: jobStage,
    ...(string(data?.sourceProject) === undefined ? {} : { sourceProject: string(data?.sourceProject) }),
    ...(parsedTimeline === undefined ? {} : { timeline: parsedTimeline }),
    ...(outputs === undefined ? {} : { outputs: outputs as DubOutput[] }),
    ...(string(data?.error) === undefined ? {} : { error: string(data?.error) }),
  };
}

function jobId(value: string): string {
  if (!value.trim() || value.includes("/") || value.includes("\\") || value.includes("\0")) throw new DubbingError("Invalid dubbing job id");
  return value.trim();
}

function postPath(stageName: DubStage): string {
  return `/dub/${stageName}`;
}

async function requestJob(request: DubbingRequest, path: string, method: "GET" | "POST", body?: unknown, signal?: AbortSignal): Promise<DubJob> {
  try {
    return parseJob(await request(path, { method, ...(body === undefined ? {} : { body }), ...(signal === undefined ? {} : { signal }) }));
  } catch (error) {
    if (error instanceof DubbingError) throw error;
    throw new DubbingError(`VoiceStudio dubbing request failed. Retry the selected step. ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Creates an HTTP/MCP-neutral adapter. The caller owns transport, credentials,
 * retries and logging. Every operation returns a validated immutable job view.
 */
export function createDubbingAdapter(request: DubbingRequest): DubbingAdapter {
  const runStage = async (stageName: DubStage, jobIdValue: string, body?: unknown): Promise<DubJob> =>
    await requestJob(request, postPath(stageName), "POST", { jobId: jobId(jobIdValue), ...(body && typeof body === "object" ? body : {}) });
  return {
    ingest(input) {
      if (!input.sourceProject.trim() || !input.mediaPath.trim() || !input.targetLanguage.trim()) throw new DubbingError("Dubbing ingest needs a source project, media path and target language");
      return requestJob(request, postPath("ingest"), "POST", {
        sourceProject: input.sourceProject,
        mediaPath: input.mediaPath,
        targetLanguage: input.targetLanguage,
        ...(input.timeline === undefined ? {} : { timeline: validateDubTimeline(input.timeline) }),
      });
    },
    transcribe: (id) => runStage("transcribe", id),
    translate: (id, input) => runStage("translate", id, input),
    timingFit: (id, input) => runStage("timing-fit", id, input),
    tts: (id, input) => runStage("tts", id, input),
    preview: (id) => runStage("preview", id),
    qc: (id) => runStage("qc", id),
    async export(id, input) {
      if (input.subtitleFormat === undefined && input.mediaFormat === undefined) throw new DubbingError("Dubbing export needs a subtitle or media format");
      return await runStage("export", id, input);
    },
    poll: async (id) => await requestJob(request, `/dub/jobs/${jobId(id)}`, "GET"),
    cancel: async (id) => await requestJob(request, `/dub/jobs/${jobId(id)}/cancel`, "POST"),
  };
}

/** Validates that generated captions and media stay within the source timeline. */
export function validateDubTimeline(value: DubTimeline): DubTimeline {
  const parsed = timeline(value);
  if (!parsed) throw new DubbingError("Dubbing timeline is invalid or exceeds the source duration");
  return parsed;
}

