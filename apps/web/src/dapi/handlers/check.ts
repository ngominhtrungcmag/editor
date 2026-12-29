/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  AdjustmentLayer, Audio, CAPTION_PRESET_STYLES, CLASSIC_PRESET_WIDTH, Cache,
  Caption, CaptionDecoderHandle, CaptionType, Chars, Composition, Computed, Fonts,
  FrameRate, Geometry, Group, Hidden, Opacity, PaintType, Scene, Sequential,
  Source, SourceError, TextStyle, Workarea, collectWorldReadinessDiagnostics,
  createTranscriptModel, framesToSeconds, getIntrinsicPaint, getParentEntity,
  isClipPath, isMaskContainer, isText, runCaptionAndFontPreflight,
  runCompositionPreflight,
} from "@orbital/runtime";

import { resolveNode } from "../lib/nodes";

import type { CaptionCue, CompositionPlayer, PreflightReport } from "@orbital/runtime";
import type { CheckIssue } from "@orbital/dapi";
import type { Entity, World } from "koota";
import type { ToolHandler } from "../handler";

// Absolute frames, [start, end).
type Interval = { start: number; end: number };

export function kindOf(entity: Entity): string {
  const parent = getParentEntity(entity);
  if (parent && isMaskContainer(parent)) return isClipPath(parent) ? "clip-path" : "mask";
  if (entity.has(Scene)) return "scene";
  if (entity.has(Group)) return entity.has(Sequential) ? "sequence" : "group";
  if (entity.has(AdjustmentLayer)) return "adjustment-layer";
  if (entity.has(Audio)) return "audio";
  if (entity.has(Caption)) return "caption";
  if (isText(entity)) return "text";
  switch (getIntrinsicPaint(entity)) {
    case PaintType.VIDEO: return "video";
    case PaintType.IMAGE: return "image";
    case PaintType.HTML: return "html";
    default: return "shape";
  }
}

// Whether the node itself puts pixels on screen. Containers don't (their
// leaves do), adjustment layers and the nodes of clip paths and masks only
// shape what others draw, and a scene's implicit background is exactly what a
// "black frame" looks like — so none of those count as coverage.
function drawsPixels(entity: Entity): boolean {
  return entity.has(Geometry)
    && !entity.has(Scene)
    && !entity.has(Group)
    && !entity.has(AdjustmentLayer)
    && !entity.has(Audio);
}

type WalkState = {
  nodes: number;
  byKind: Record<string, number>;
  depth: number;
  issues: CheckIssue[];
  coverage: Interval[];
  captionNodes: Entity[];
  /** Frames→seconds on the checked node's own clock (capture --time's). */
  rel: (frames: number) => number;
};

/**
 * One pass over the subtree: count, classify, surface per-node issues, and
 * collect the intervals where something actually draws. `window` is the
 * intersection of every ancestor's visible span — null once an ancestor is
 * hidden, transparent, or out of window, at which point nothing below can
 * contribute pixels (but still counts toward stats and per-node issues).
 */
function visit(entity: Entity, window: Interval | null, depth: number, state: WalkState): void {
  state.nodes += 1;
  const kind = kindOf(entity);
  state.byKind[kind] = (state.byKind[kind] ?? 0) + 1;
  if (depth > state.depth) state.depth = depth;

  if (entity.has(Caption)) state.captionNodes.push(entity);

  const stamp = entity.get(Source)?.value;
  const failure = entity.get(SourceError);
  if (failure) {
    state.issues.push({
      code: "source-error",
      severity: "error",
      node: stamp,
      message: `Source failed to load: ${failure.value}`,
    });
  }

  const computed = entity.get(Computed)!;
  let visible = window;

  if (computed.duration === 0) {
    state.issues.push({
      code: "zero-duration",
      severity: "warning",
      node: stamp,
      message: "Zero duration — the node never renders",
    });
    visible = null;
  }

  if (entity.has(Hidden)) visible = null;

  // A keyframed node may animate its opacity up from 0, so only a static 0
  // is called out (and dropped from coverage).
  const animated = (entity.get(Cache)?.keyframeTracks.length ?? 0) > 0;
  if (entity.get(Opacity)?.value === 0 && !animated) {
    state.issues.push({
      code: "transparent",
      severity: "warning",
      node: stamp,
      message: "Opacity is 0 — the node renders fully transparent",
    });
    visible = null;
  }

  if (visible !== null) {
    const start = Math.max(visible.start, computed.start);
    const end = Math.min(visible.end, computed.end);
    if (start >= end) {
      state.issues.push({
        code: "never-visible",
        severity: "warning",
        node: stamp,
        message: `Never visible — plays ${state.rel(computed.start)}s to ${state.rel(computed.end)}s, outside the window its ancestors play`,
      });
      visible = null;
    } else {
      visible = { start, end };
    }
  }

  if (visible !== null && drawsPixels(entity)) state.coverage.push(visible);

  const cache = entity.get(Cache);
  for (const child of cache?.children ?? []) visit(child, visible, depth + 1, state);
  // The nodes of clip paths and masks are worth counting and checking, but
  // they add no pixels.
  const containers = [
    ...cache?.clipPaths ?? [],
    ...cache?.masks ?? [],
    ...(cache?.effects ?? []).flatMap((effect) => effect.get(Cache)?.masks ?? []),
  ];
  for (const container of containers) {
    for (const child of container.get(Cache)?.children ?? []) {
      visit(child, null, depth + 1, state);
    }
  }
}

/** The spans of `window` no coverage interval touches. */
function findGaps(window: Interval, coverage: Interval[]): Interval[] {
  const sorted = [...coverage].sort((a, b) => a.start - b.start);
  const gaps: Interval[] = [];
  let cursor = window.start;
  for (const { start, end } of sorted) {
    if (start > cursor) gaps.push({ start: cursor, end: Math.min(start, window.end) });
    cursor = Math.max(cursor, end);
    if (cursor >= window.end) break;
  }
  if (cursor < window.end) gaps.push({ start: cursor, end: window.end });
  // Sub-frame slivers are rounding, not black frames.
  return gaps.filter((gap) => gap.end - gap.start >= 1);
}

function buildCaptionCues(entity: Entity): CaptionCue[] {
  const decoder = entity.get(CaptionDecoderHandle);
  if (decoder && decoder.groups.length > 0) {
    return decoder.groups.map((group, index) => ({
      id: `cue-${index + 1}`,
      startMs: Math.round((group[0]?.start ?? 0) * 1000),
      endMs: Math.round((group.at(-1)?.end ?? 0) * 1000),
      text: group.map((word) => word.text).join(" "),
    }));
  }

  const chars = entity.get(Chars)?.value;
  if (chars && chars.length > 0) {
    return [{ id: "cue-1", startMs: 0, endMs: 1000, text: chars }];
  }

  return [];
}

export const check: ToolHandler<"check"> = async ({ id }, ctx) => {
  const { world, engine } = ctx.requireSession();
  return checkScene(world, resolveNode(world, id), engine?.player);
};

export function checkScene(world: World, target: Entity, player?: CompositionPlayer) {
  const fps = world.get(FrameRate)?.value ?? 30;

  const computed = target.get(Computed)!;

  // The span the node actually plays: its bounds, narrowed by a workarea
  // when one is set (workarea frames count from the node's start, the way
  // the encoder and playback read them).
  let window: Interval = { start: computed.start, end: computed.end };
  const workarea = target.get(Workarea);
  if (workarea) {
    const start = Math.min(computed.end, computed.start + Math.max(0, workarea.start));
    const end = Math.max(start, Math.min(computed.end, workarea.end ? computed.start + workarea.end : computed.end));
    window = { start, end };
  }

  const rel = (frames: number) => Math.round(framesToSeconds(frames - computed.start, fps) * 1000) / 1000;
  const state: WalkState = { nodes: 0, byKind: {}, depth: 0, issues: [], coverage: [], captionNodes: [], rel };
  visit(target, window, 0, state);

  const issues: CheckIssue[] = [];
  if (window.end > window.start) {
    if (state.coverage.length === 0) {
      // A group of only audio clips is a legitimate thing to check; an
      // empty visual subtree is not.
      const audioOnly = (state.byKind["audio"] ?? 0) > 0;
      issues.push({
        code: "no-visuals",
        severity: audioOnly ? "warning" : "error",
        message: audioOnly
          ? "No visual content in the subtree — fine for audio-only nodes, black frames otherwise"
          : "No visual content anywhere in the subtree — every frame renders empty",
      });
    } else {
      const gaps = findGaps(window, state.coverage);
      if (gaps.length > 0) {
        const total = gaps.reduce((sum, gap) => sum + (gap.end - gap.start), 0);
        issues.push({
          code: "black-frames",
          severity: "error",
          message: `No visuals scheduled in ${gaps.length} span${gaps.length === 1 ? "" : "s"} totaling ${rel(computed.start + total)}s — likely black frames`,
          ranges: gaps.map((gap) => ({ start: rel(gap.start), end: rel(gap.end) })),
        });
      }
    }
  }
  issues.push(...state.issues);

  const preflight: PreflightReport | null =
    player && (world.get(Composition) || player.getState().composition)
      ? runCompositionPreflight(player, world)
      : null;
  const readiness = preflight ? preflight.diagnostics : collectWorldReadinessDiagnostics(world);
  const seenSourceErrors = new Set(
    state.issues
      .filter((issue) => issue.code === "source-error" && issue.node)
      .map((issue) => issue.node!),
  );
  const seenReadinessMessages = new Set<string>();
  for (const item of readiness.items) {
    seenReadinessMessages.add(item.message);
    if (item.status === "failed" && !item.barrier && item.node && seenSourceErrors.has(item.node)) {
      continue;
    }
    const tags = [
      `status=${item.status}`,
      ...(item.barrier ? [`barrier="${item.barrier}"`] : []),
      ...(item.asset ? [`asset="${item.asset}"`] : []),
    ].join(" ");
    issues.push({
      code: "source-error",
      severity: item.status === "pending" ? "warning" : "error",
      ...(item.node ? { node: item.node } : {}),
      message: `[${tags}] ${item.message} — ${item.remediation}`,
    });
  }

  if (preflight) {
    for (const item of preflight.issues) {
      if (seenReadinessMessages.has(item.message)) continue;
      const tags = [
        `preflight=${item.code}`,
        ...(item.font ? [`font="${item.font}"`] : []),
        ...(item.asset ? [`asset="${item.asset}"`] : []),
        ...(item.barrier ? [`barrier="${item.barrier}"`] : []),
      ].join(" ");
      issues.push({
        code: "source-error",
        severity: item.severity,
        message: `[${tags}] ${item.message} — ${item.remediation}`,
      });
    }
  }

  if (state.captionNodes.length > 0) {
    const loadedFontFamilies = (world.get(Fonts)?.list ?? []).map((font) => font.family);
    for (const captionNode of state.captionNodes) {
      const stamp = captionNode.get(Source)?.value;
      const captionType = captionNode.get(Caption)?.type ?? CaptionType.CLASSIC;
      const presetStyle = CAPTION_PRESET_STYLES[captionType];
      const textStyle = captionNode.get(TextStyle);
      const fontFamily = textStyle?.fontFamily ?? presetStyle?.fontFamily;
      const fontSizePx = textStyle?.fontSize ?? presetStyle?.fontSize ?? 48;
      const computedWidth = captionNode.get(Computed)?.width;
      const maxWidthPx = computedWidth && computedWidth > 0 ? computedWidth : CLASSIC_PRESET_WIDTH;
      const transcript = createTranscriptModel(buildCaptionCues(captionNode));

      const captionPreflight = runCaptionAndFontPreflight({
        transcript,
        requiredFonts: fontFamily ? [{ family: fontFamily, required: true }] : [],
        loadedFontFamilies,
        maxWidthPx,
        fontSizePx,
      });

      for (const issue of captionPreflight.issues) {
        const tags = [
          `preflight=${issue.code}`,
          ...(issue.fontFamily ? [`font="${issue.fontFamily}"`] : []),
          ...(issue.cueId ? [`cue="${issue.cueId}"`] : []),
        ].join(" ");
        issues.push({
          code: "source-error",
          severity: issue.severity,
          ...(stamp ? { node: stamp } : {}),
          message: `[${tags}] ${issue.message} — ${issue.remediation}`,
        });
      }
    }
  }

  return {
    stats: {
      nodes: state.nodes,
      byKind: state.byKind,
      depth: state.depth,
      duration: rel(computed.start + (window.end - window.start)),
    },
    issues,
  };
}
