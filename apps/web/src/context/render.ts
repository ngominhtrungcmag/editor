/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSignal } from "solid-js";
import { Computed, FrameRate, MotionBlur, Workarea } from "@orbital/runtime";

import { createCapture } from "@/engine/capture";
import { track } from "@/lib/analytics";

import type { Entity } from "koota";
import type { EncoderConfig, ExportResult } from "@orbital/encoder";
import type { Capture } from "@/engine/capture";
import type { Engine } from "@/engine";

/**
 * Unified scene render path, used by the UI export (`ExportProvider.exportScene`)
 * and the agent's export tool (`dapi/handlers/export`): the export
 * progress overlay, the engine stop/start lifecycle, the capture world the
 * encode runs against, progress reporting, cancel wiring, and the export
 * analytics events all live in {@link renderScene}.
 */

/** The encoder settings a render takes: the encoder's, less how it is driven. */
export type ExportConfig = Omit<
  EncoderConfig,
  "target" | "scene" | "onProgress" | "realizeScene" | "comment"
>;

export type RenderOverlayState = {
  /** No video track is encoded: video is off, or the container is audio-only. */
  audioOnly: boolean;
  /** Another window is exporting; this one starts when it is done. */
  waiting?: boolean;
  progress: number;
  remaining?: { minutes: number; seconds: number };
};

const PROGRESS_LOG_STEP = 2;

const [overlay, setOverlay] = createSignal<RenderOverlayState | null>(null);
let cancelActive: (() => void) | undefined;

/** Reactive overlay state; `null` when no render is in flight. Read by `<ExportProgress>`. */
export const renderOverlay = overlay;

/** Cancel the render currently in flight, if any. Wired to the overlay's Cancel button. */
export function cancelRender() {
  cancelActive?.();
}

export type RenderSceneOptions = {
  /** Scene entity to encode. */
  scene: Entity;
  /** Where to write the output (a save-picker handle in the UI, a file path handle from the CLI). */
  target: NonNullable<EncoderConfig["target"]>;
  /** Encoder settings (resolution, codecs, format, ...). */
  config?: Partial<EncoderConfig>;
  /** The project's folder, so the encode compiles the sources as they are now. */
  dir?: string;
  /** Who asked for the render: the in-app export, or an agent through the export tool. */
  source: "ui" | "agent";
  /** Optional half-open frame range for a partial render. */
  startFrame?: number;
  endFrame?: number;
};

/**
 * Renders one at a time across the app's windows: two at once share one GPU and
 * one video encoder, and hold two capture worlds in memory. The lock goes with
 * its window, so one that closes or crashes lets the next start.
 */
export async function renderScene(engine: Engine, options: RenderSceneOptions): Promise<ExportResult> {
  // Missing outside a secure context, where there is only this page to mind.
  if (!navigator.locks) return render(engine, options);

  const { config } = options;
  const wait = new AbortController();
  cancelActive = () => wait.abort();
  setOverlay({ audioOnly: isAudioOnly(config), waiting: true, progress: 0 });
  try {
    return await navigator.locks.request("orbital-export", { signal: wait.signal }, () => render(engine, options));
  } catch (error) {
    if (wait.signal.aborted) return { type: "canceled" };
    throw error;
  } finally {
    cancelActive = undefined;
    setOverlay(null);
  }
}

const isAudioOnly = (config: RenderSceneOptions["config"]) => config?.video?.enabled === false || config?.format === "ogg";

async function render(
  engine: Engine,
  { scene, target, config, dir, source, startFrame, endFrame }: RenderSceneOptions,
): Promise<ExportResult> {
  const world = engine.world;

  const workarea = scene.get(Workarea);
  const computed = scene.get(Computed);
  const sourceStart = workarea ? workarea.start : 0;
  const sourceEnd = workarea ? workarea.end : (computed?.duration ?? 0);
  const rangeStart = startFrame ?? sourceStart;
  const rangeEnd = endFrame ?? sourceEnd;
  // A few callers construct a scene without timing metadata while the capture
  // world supplies the actual duration later. Preserve that deferred path for
  // a zero-length source, while validating all explicit ranges once a duration
  // is known.
  if (sourceEnd > 0 && (rangeStart < 0 || rangeEnd <= rangeStart || rangeEnd > sourceEnd)) {
    throw new Error(`Invalid render frame range ${rangeStart}..${rangeEnd} for scene duration ${sourceEnd}`);
  }
  const frames = rangeEnd - rangeStart;
  const sourceRate = world.get(FrameRate)?.value || 30;
  const duration = frames / sourceRate;

  const audioOnly = isAudioOnly(config);

  let canceled = false;
  cancelActive = () => { canceled = true; };
  setOverlay({ audioOnly, progress: 0, remaining: undefined });

  let logged = -1;
  const logProgress = (percent: number) => {
    if (percent - logged < PROGRESS_LOG_STEP && percent < 100) return;
    logged = percent;
    console.info(`[export] ${percent}%`);
  };

  engine.stop();

  const event = {
    source,
    format: config?.format,
    resolution: config?.video?.resolution,
    fps: config?.video?.fps,
    subframes: config?.video?.subframes,
    scene_duration_s: Math.round(duration),
  };
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const failed = (error: unknown) =>
    track("export_failed", {
      ...event,
      duration_ms: elapsed(),
      // Ensure its not too long for the database.
      error: String((error as Error)?.message ?? "unknown")
        .replace(/(?:[A-Za-z]:)?[\\/][^\s'"`]+/g, "<path>")
        .slice(0, 200),
    });
  track("export_started", {
    ...event,
    video_codec: config?.video?.codec,
    audio_codec: config?.audio?.codec,
  });

  let capture: Capture | undefined;
  try {
    const subframes = audioOnly ? 1 : config?.video?.subframes ?? 1;
    capture = await createCapture(world, scene, {
      dir,
      frameRate: config?.video?.fps,
      motionBlur: subframes === 1 ? null : (await import("@orbital/encoder")).motionBlurOf(subframes),
      mode: audioOnly ? "offline-audio" : "offline-video",
    });

    // The encoder honors the capture world's Workarea. Use a half-open range
    // so an agent can render a short review segment without editing the source.
    // The renderer normally exposes the capture node. Keep the deferred
    // zero-duration path tolerant of lightweight test/host captures that only
    // implement disposal.
    if (capture.node) {
      // The range is in the project's frames, the capture runs at the export's.
      // With motion blur that is `stride` world frames to each one written.
      const stride = capture.world.get(MotionBlur)?.stride ?? 1;
      const scale = (capture.world.get(FrameRate)?.value ?? sourceRate) / stride / sourceRate;
      // At least one frame; an end of 0 (duration not known yet) means the whole scene.
      const end = rangeEnd && Math.max(1, Math.round(rangeEnd * scale));
      const start = Math.min(Math.round(rangeStart * scale), Math.max(0, end - 1));
      capture.node.add(Workarea);
      capture.node.set(Workarea, { start: start * stride, end: end * stride });
    }

    if (canceled) return { type: "canceled" };

    // Encoder code includes container, codec and muxer implementations. Load it
    // only after an export has actually started so normal editor startup does
    // not parse or retain the export dependency graph.
    const { createEncoder } = await import("@orbital/encoder");

    const encoder = await createEncoder(capture.world, {
      ...config,
      target,
      comment: `Made with Orbital Studio v${APP_VERSION}`,
      onProgress(p) {
        const percent = Math.round((p.progress / p.total) * 100);
        logProgress(percent);
        setOverlay((prev) =>
          prev
            ? {
              ...prev,
              progress: percent,
              remaining: {
                minutes: p.remaining.getUTCMinutes(),
                seconds: p.remaining.getUTCSeconds(),
              },
            }
            : prev,
        );
      },
    });

    if (canceled) encoder.cancel();
    cancelActive = encoder.cancel;
    const result = await encoder.render();

    if (result.type === "success") {
      track("export_succeeded", { ...event, duration_ms: elapsed() });
    } else if (result.type === "canceled") {
      track("export_canceled", { ...event, duration_ms: elapsed() });
    } else if (result.type === "error") {
      failed(result.error);
    }

    return result;
  } catch (error) {
    // Setup failures (capture, encoder) as well as a throwing encode.
    failed(error);
    throw error;
  } finally {
    cancelActive = undefined;
    setOverlay(null);
    capture?.dispose();
    engine.start();
  }
}
