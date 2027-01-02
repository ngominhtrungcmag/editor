/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { For, Show, splitProps } from "solid-js";
import type {
  Easing,
  LinearGradientPaintProps,
  PathProps,
  RadialGradientPaintProps,
  StrokeProps,
} from "@diffusionstudio/jsx";

const shapes = {
  arrow: "M0 35 H60 V0 L100 50 L60 100 V65 H0 Z",
  diamond: "M50 0 L100 50 L50 100 L0 50 Z",
  star: "M50 0 L62 35 L100 38 L71 62 L81 100 L50 77 L19 100 L29 62 L0 38 L38 35 Z",
  check: "M0 52 L33 85 L100 15",
  wave: "M0 50 C20 0 30 0 50 50 S80 100 100 50",
} as const;

type VectorProps = Omit<PathProps, "d"> & (
  | { shape: keyof typeof shapes; d?: never }
  | { d: string; shape?: never }
) & {
  stroke?: string;
  strokeWidth?: StrokeProps["width"];
  /** Seconds from clip start to fully drawn. Omit for a static path. */
  draw?: number;
  drawEase?: Easing;
};

export function Vector(props: VectorProps) {
  const [local, path] = splitProps(props, [
    "shape", "d", "viewBox", "stroke", "strokeWidth", "draw", "drawEase", "children",
  ]);
  return (
    <path
      {...path}
      d={local.shape ? shapes[local.shape] : local.d}
      viewBox={local.viewBox ?? (local.shape ? "0 0 100 100" : undefined)}
    >
      <Show when={local.stroke}>
        {(color) => <stroke color={color()} width={local.strokeWidth} cap="round" join="round" />}
      </Show>
      <Show when={Number.isFinite(local.draw) && (local.draw ?? 0) > 0}>
        <keyframeTrack property="trimEnd">
          <keyframe time={0} value={0} easing={local.drawEase ?? "easeInOut"} />
          <keyframe time={local.draw ?? 0} value={1} />
        </keyframeTrack>
      </Show>
      {local.children}
    </path>
  );
}

type GradientColor = string | readonly [offset: number, color: string, opacity?: number];
type GradientColors = { colors: readonly [GradientColor, GradientColor, ...GradientColor[]] };

function Stops(props: GradientColors) {
  return (
    <For each={props.colors}>
      {(stop, i) => typeof stop === "string"
        ? <colorStop color={stop} offset={i() / (props.colors.length - 1)} />
        : <colorStop offset={stop[0]} color={stop[1]} opacity={stop[2]} />}
    </For>
  );
}

export function LinearFill(props: Omit<LinearGradientPaintProps, "children"> & GradientColors) {
  const [local, paint] = splitProps(props, ["colors"]);
  return <linearGradientPaint {...paint}><Stops colors={local.colors} /></linearGradientPaint>;
}

export function RadialFill(props: Omit<RadialGradientPaintProps, "children"> & GradientColors) {
  const [local, paint] = splitProps(props, ["colors"]);
  return <radialGradientPaint {...paint}><Stops colors={local.colors} /></radialGradientPaint>;
}
