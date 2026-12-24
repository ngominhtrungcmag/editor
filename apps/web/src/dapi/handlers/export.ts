/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Computed, FrameRate, Workarea } from "@orbital/runtime";
import { isAbsoluteSource } from "@orbital/assets";
import { DapiError } from "@orbital/dapi";

import { cancelRender, renderOverlay, renderScene } from "@/context/render";
import { ElectronWritableFileHandle } from "@/lib/electron-file-writable";
import { ProjectConfig as ProjectConfigTrait } from "@/engine/traits";
import { sceneConfigKey } from "@/engine/project-config";
import { getDefaultExportTemplate, VIDEO_FORMAT_OPTIONS } from "@/components/sidebar-right/inspector/export-templates";
import { isLegacyDesktop } from "@/lib/desktop";
import { mainBridge } from "@/lib/ipc";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { requireScene } from "../lib/scene";

import type { AudioCodec, OutputFormat, VideoCodec } from "mediabunny";
import type { WritableFileTarget } from "@orbital/encoder";
import type { ExportSettings } from "@orbital/dapi";
import type { ContainerFormat, ExportConfig } from "@/engine/project-config";
import type { ToolHandler } from "../handler";

/**
 * The container the export writes: the output extension when a path was
 * given (ffmpeg's rule — the file must be what its name says), the config's
 * format otherwise, mp4 when neither says. A given path settles it entirely,
 * so a bad config format only fails an export that would actually use it.
 */
function resolveFormat(path: string | undefined, config: ExportConfig): ContainerFormat {
  const supported = VIDEO_FORMAT_OPTIONS.map((format) => `.${format}`).join(", ");
  if (path !== undefined) {
    if (!isAbsoluteSource(path)) {
      throw new DapiError("invalid-input", `The output path must be absolute (got "${path}").`);
    }
    const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
    if (!extension || !VIDEO_FORMAT_OPTIONS.includes(extension as ContainerFormat)) {
      throw new DapiError("invalid-input", `The output path must end in a container extension: ${supported}.`);
    }
    return extension as ContainerFormat;
  }
  const format = config.format ?? "mp4";
  if (!VIDEO_FORMAT_OPTIONS.includes(format)) {
    throw new DapiError(
      "invalid-input",
      `The export entry names an unknown format "${format}" — use one of ${supported.replaceAll(".", "")}.`,
    );
  }
  return format;
}

/** The container's format class, imported on demand: the muxers are not part of the main bundle. */
async function outputFormat(format: ContainerFormat): Promise<OutputFormat> {
  const { MovOutputFormat, Mp4OutputFormat, OggOutputFormat, WebMOutputFormat } = await import("mediabunny");
  switch (format) {
    case "webm":
      return new WebMOutputFormat();
    case "ogg":
      return new OggOutputFormat();
    case "mov":
      return new MovOutputFormat();
    default:
      return new Mp4OutputFormat();
  }
}

/** What each container is given when the entry's codec cannot go in it. */
const FALLBACK_VIDEO: Record<ContainerFormat, VideoCodec> = { mp4: "avc", mov: "avc", webm: "vp9", ogg: "vp9" };
const FALLBACK_AUDIO: Record<ContainerFormat, AudioCodec> = { mp4: "aac", mov: "aac", webm: "opus", ogg: "opus" };

/**
 * The entry's codecs, reconciled with the container the extension picked: an
 * entry written for MP4 names AAC, which WebM and Ogg cannot hold, so an
 * export to `.webm` would fail on the codec rather than produce the file the
 * name asks for. A codec the container cannot contain is swapped for the
 * container's own (Opus for WebM and Ogg audio, VP9 for WebM video); the
 * echoed config carries the swap. Codecs the container can hold stay as
 * written, including ones the entry leaves to the encoder's default.
 */
async function reconcileCodecs(settings: ExportConfig, format: ContainerFormat): Promise<ExportConfig> {
  const container = await outputFormat(format);
  const video = settings.video?.codec;
  const audio = settings.audio?.codec;
  const videoCodec = video && !container.getSupportedVideoCodecs().includes(video) ? FALLBACK_VIDEO[format] : video;
  const audioCodec = audio && !container.getSupportedAudioCodecs().includes(audio) ? FALLBACK_AUDIO[format] : audio;
  return {
    ...settings,
    ...(videoCodec !== video ? { video: { ...settings.video, codec: videoCodec } } : {}),
    ...(audioCodec !== audio ? { audio: { ...settings.audio, codec: audioCodec } } : {}),
  };
}

export const exportScene: ToolHandler<"export"> = async ({ id, path, inputProps, preset, startFrame, endFrame, noAudio }, ctx) => {
  const legacy = isLegacyDesktop();
  if (legacy && path !== undefined) {
    throw new DapiError("unsupported", "Legacy DAPI exports use a private temporary directory.");
  }
  const { world, project, engine } = ctx.requireSession();
  const scene = requireScene(world, id, "export");

  // The scene's entry in the project's package.json (`diffusion.export.<id>`)
  // — the same one the app's export panel writes — so a tool export
  // reproduces the in-app one; a scene without an entry uses the default
  // template, the way ⌘E does. `template` is only the preset's label.
  const base = world.get(ProjectConfigTrait)?.exportOf(scene) ?? getDefaultExportTemplate();
  const format = resolveFormat(path, { format: base.format, video: base.video, audio: base.audio });
  const presetSettings = preset === "preview"
    ? { video: { resolution: 540, fps: 15, bitrate: 2_000_000, subframes: 1 }, audio: { enabled: false } }
    : preset === "draft"
      ? { video: { resolution: 720, fps: 24, bitrate: 4_000_000, subframes: 1 }, audio: { bitrate: 96_000 } }
      : {};
  const settings = await reconcileCodecs({
    format,
    video: { ...base.video, ...presetSettings.video },
    audio: { ...base.audio, ...presetSettings.audio, ...(noAudio ? { enabled: false } : {}) },
  }, format);
  const key = sceneConfigKey(scene) ?? id;
  const target = path ?? `${project.dir()}/exports/${key.replace(/[^\w.-]+/g, "-")}.${format}`;

  // Fail before the render machinery spins up: an unencodable configuration
  // is known right away (same precheck the UI export runs).
  const videoEnabled = format !== "ogg" && settings.video?.enabled !== false;
  const computed = scene.get(Computed);
  const { computeOutputSize } = await import("@orbital/encoder");
  const { width, height } = computeOutputSize(
    computed?.width || 1920,
    computed?.height || 1080,
    settings.video?.resolution ?? 1080,
  );
  if (videoEnabled) {
    const { canEncodeVideo } = await import("mediabunny");
    const codec = settings.video?.codec ?? "avc";
    const encodable = await canEncodeVideo(codec, { width, height, bitrate: settings.video?.bitrate ?? 10e6 });
    if (!encodable) {
      throw new DapiError(
        "unsupported",
        `Cannot encode ${codec.toUpperCase()} at ${width}×${height}. ` +
        "Set a lower resolution, a lower bitrate, or another codec in the scene's export entry.",
      );
    }
  }

  const workarea = scene.get(Workarea);
  const sourceStart = workarea ? workarea.start : 0;
  const sourceEnd = workarea ? workarea.end : computed?.duration ?? 0;
  const rangeStart = startFrame ?? sourceStart;
  const rangeEnd = endFrame ?? sourceEnd;
  if (rangeStart < sourceStart || rangeEnd <= rangeStart || rangeEnd > sourceEnd) {
    throw new DapiError("invalid-input", `Render frame range ${rangeStart}..${rangeEnd} is outside ${sourceStart}..${sourceEnd}.`);
  }
  const frames = rangeEnd - rangeStart;
  const duration = frames / (world.get(FrameRate)?.value || 30);

  // renderScene owns the one render slot (it stops the live engine and
  // raises the progress overlay), so refuse a second export rather than
  // interleave. No await sits between this check and renderScene claiming
  // the overlay, so two racing requests cannot both pass.
  if (renderOverlay()) {
    throw new DapiError("busy", "An export is already running — wait for it to finish, or cancel it in the app.");
  }

  const config = { ...settings, format } satisfies ExportSettings;
  const renderConfig = inputProps === undefined ? config : { ...config, inputProps };
  const metadata = { width: videoEnabled ? width : 0, height: videoEnabled ? height : 0, duration, config };
  if (legacy) {
    // The positioned encoder stream never grows beyond the desktop transfer cap.
    const buffer = new Uint8Array(4 * 1024 * 1024);
    let size = 0;
    const bounded: WritableFileTarget = {
      async createWritable() {
        return new WritableStream({
          write({ position, data }) {
            ctx.signal.throwIfAborted();
            if (position + data.length > buffer.length) {
              throw new DapiError("unsupported", "The export exceeds the 4 MiB transfer limit.");
            }
            buffer.set(data, position);
            size = Math.max(size, position + data.length);
          },
        });
      },
    };
    ctx.signal.throwIfAborted();
    ctx.signal.addEventListener("abort", cancelRender, { once: true });
    try {
      const result = await renderScene(engine, { scene, target: bounded, config: renderConfig, dir: project.dir(), source: "agent", startFrame: rangeStart, endFrame: rangeEnd });
      if (result.type === "canceled") throw new DapiError("canceled", "Export canceled in the app");
      if (result.type === "error") throw result.error;
      ctx.signal.throwIfAborted();
      const transfer = { ...metadata, path: "", size, bytes: buffer.subarray(0, size) };
      return transfer;
    } finally {
      ctx.signal.removeEventListener("abort", cancelRender);
    }
  }

  const handle = new ElectronWritableFileHandle(target);
  try {
    const result = await renderScene(engine, {
      scene,
      target: handle,
      config: renderConfig,
      dir: project.dir(),
      source: "agent",
      startFrame: rangeStart,
      endFrame: rangeEnd,
    }
    );
    if (result.type === "canceled") {
      throw new DapiError("canceled", "Export canceled in the app");
    }
    if (result.type === "error") {
      throw result.error;
    }
  } catch (error) {
    // Close the fd and drop the partial file; a failed export leaves nothing.
    await handle.dispose().catch(() => { });
    throw error;
  }

  const stat = await mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_STAT, { dir: project.dir(), source: target });

  return { ...metadata, path: target, size: stat?.size ?? 0 };
};
