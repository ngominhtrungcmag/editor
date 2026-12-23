/* A ten-second cartoon drawn in code: a cat walks a rooftop, spots the moon and
 * jumps onto it. One set of drawings in four looks: change "look" in the
 * inspector.
 *
 *   cp examples/12-cartoon.tsx ~/Projects/cartoon/index.tsx
 *   diffusion open ~/Projects/cartoon
 *
 * Every frame is a pure function of the frame number, so scrubbing, capture and
 * export agree. To make your own film, keep "Tools" and "Looks" and replace
 * "Character", "World" and "Timeline". The method is in skills/orbital-animation.md.
 */

import { createEffect } from "solid-js";
import { useResolution, useTicker } from "@diffusionstudio/jsx";
import type { SceneNode } from "@diffusionstudio/jsx";

/** @inspect select options="cut-paper,sketchbook,rubber-hose,pixel" */
const look = "cut-paper";

/** @inspect color path="Colors/Cat" */
const catColor = "#f08a3c";

/** @inspect color path="Colors/Sky" */
const skyColor = "#232a63";

/** @inspect color path="Colors/Moon" */
const moonColor = "#ffd86b";

const W = 1920;
const H = 1080;
const FPS = 30;
const SECONDS = 10;

type Look = "cut-paper" | "sketchbook" | "rubber-hose" | "pixel";
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Pt = [x: number, y: number];
type Colors = { cat: string; sky: string; moon: string };
/** What a drawing needs: where to draw, in which look, and the boil index that re-inks the line. */
type Pen = { ctx: Ctx; look: Look; boil: number };

// ---------------------------------------------------------------- Tools

const TAU = Math.PI * 2;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const mix = (a: number, b: number, u: number) => a + (b - a) * u;

const ease = {
  linear: (u: number) => u,
  in: (u: number) => u * u * u,
  out: (u: number) => 1 - (1 - u) ** 3,
  inOut: (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (2 - 2 * u) ** 3 / 2),
};

/** The value at t of a list of [time, value, easing into the next key]. */
function key(t: number, keys: [number, number, ((u: number) => number)?][]): number {
  const next = keys.findIndex(([time]) => time > t);
  if (next === 0) return keys[0]![1];
  if (next < 0) return keys.at(-1)![1];
  const [t0, a, curve = ease.inOut] = keys[next - 1]!;
  const [t1, b] = keys[next]!;
  return mix(a, b, curve((t - t0) / (t1 - t0)));
}

/** A spring that starts at rest when t reaches zero, swings and settles. */
const settle = (t: number, decay: number, speed: number) => (t <= 0 ? 0 : Math.exp(-decay * t) * Math.sin(speed * t));

/** Seeded randomness: the same key always gives the same series. Never use Math.random in a drawing. */
function rng(seed: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let v = Math.imul(a ^ (a >>> 15), 1 | a);
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}

function ellipse(cx: number, cy: number, rx: number, ry: number, rotation = 0): Pt[] {
  const count = Math.max(14, Math.min(44, Math.round((rx + ry) / 4)));
  return Array.from({ length: count }, (_, i): Pt => {
    const x = Math.cos((i / count) * TAU) * rx;
    const y = Math.sin((i / count) * TAU) * ry;
    return [cx + x * Math.cos(rotation) - y * Math.sin(rotation), cy + x * Math.sin(rotation) + y * Math.cos(rotation)];
  });
}

/** Straight edges cut into pieces, so a look can wobble or tear them. */
function polygon(corners: Pt[], step = 40): Pt[] {
  return corners.flatMap((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    const count = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    return Array.from({ length: count }, (_, n): Pt => [mix(a[0], b[0], n / count), mix(a[1], b[1], n / count)]);
  });
}

/** A leg, tail or line: a bent stroke from a to b with a round tip, width0 thick at a and width1 at b. */
function limb(a: Pt, bend: Pt, b: Pt, width0: number, width1: number): Pt[] {
  const left: Pt[] = [];
  const right: Pt[] = [];
  let angle = 0;
  for (let i = 0; i <= 12; i++) {
    const u = i / 12;
    const at = (n: 0 | 1) => mix(mix(a[n], bend[n], u), mix(bend[n], b[n], u), u);
    const slope = (n: 0 | 1) => mix(bend[n] - a[n], b[n] - bend[n], u);
    angle = Math.atan2(slope(1), slope(0));
    const r = mix(width0, width1, u) / 2;
    left.push([at(0) + Math.sin(angle) * r, at(1) - Math.cos(angle) * r]);
    right.unshift([at(0) - Math.sin(angle) * r, at(1) + Math.cos(angle) * r]);
  }
  const tip = [1, 2, 3, 4].map((i): Pt => {
    const turn = angle - Math.PI / 2 + (i / 5) * Math.PI;
    return [b[0] + (Math.cos(turn) * width1) / 2, b[1] + (Math.sin(turn) * width1) / 2];
  });
  return [...left, ...tip, ...right];
}

// ---------------------------------------------------------------- Looks

function trace(ctx: Ctx, points: Pt[]) {
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
}

function wobble(points: Pt[], seed: string, amount: number): Pt[] {
  const random = rng(seed);
  return points.map(([x, y]): Pt => [x + (random() - 0.5) * 2 * amount, y + (random() - 0.5) * 2 * amount]);
}

/** A 1930s print has no colour: the same palette by brightness, on warm grey. */
function sepia(color: string): string {
  const value = parseInt(color.slice(1), 16);
  const light = (0.3 * (value >> 16) + 0.59 * ((value >> 8) & 255) + 0.11 * (value & 255)) / 255;
  return `rgb(${Math.round(30 + 215 * light)} ${Math.round(27 + 208 * light)} ${Math.round(22 + 184 * light)})`;
}

/**
 * Draws one shape in the current look. Every shape goes through here, which is
 * what lets a look change without touching the drawings. The name seeds the edge:
 * unique per shape, the same on every frame. "detail" is for small marks such as
 * eyes and windows, which get no torn edge or outline.
 */
function mark({ ctx, look, boil }: Pen, name: string, points: Pt[], color: string, detail = false) {
  if (look === "pixel" || (detail && look !== "sketchbook")) {
    trace(ctx, points);
    ctx.fillStyle = look === "rubber-hose" ? sepia(color) : color;
    ctx.fill();
    return;
  }
  ctx.lineJoin = "round";
  if (look === "cut-paper") {
    const edge = wobble(points, name, 2.2);
    ctx.save();
    ctx.translate(6, 9);
    trace(ctx, edge);
    ctx.fillStyle = "rgb(12 8 32 / 0.3)";
    ctx.fill();
    ctx.restore();
    trace(ctx, edge);
    ctx.strokeStyle = "#f8eedb";
    ctx.lineWidth = 4;
    ctx.stroke();
    trace(ctx, wobble(points, name + "/face", 1.4));
    ctx.fillStyle = color;
    ctx.fill();
  } else if (look === "sketchbook") {
    trace(ctx, points);
    ctx.fillStyle = "#f6f1e4";
    ctx.fill();
    ctx.globalAlpha = detail ? 0.9 : 0.5;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgb(44 40 52 / 0.75)";
    ctx.lineWidth = detail ? 1.5 : 2.6;
    for (const pass of detail ? [0] : [0, 1]) {
      trace(ctx, wobble(points, name + pass + "/" + boil, detail ? 0.6 : 1.8));
      ctx.stroke();
    }
  } else {
    trace(ctx, points);
    ctx.fillStyle = sepia(color);
    ctx.fill();
    ctx.strokeStyle = "#1a1713";
    ctx.lineWidth = 8;
    ctx.stroke();
  }
}

let grain: OffscreenCanvas | undefined;

/** The surface the film is printed on, over the finished picture. */
function finish({ ctx, look, boil }: Pen) {
  if (!grain) {
    grain = new OffscreenCanvas(256, 256);
    const tile = grain.getContext("2d")!;
    const random = rng("grain");
    for (let i = 0; i < 9000; i++) {
      tile.fillStyle = random() < 0.5 ? "rgb(0 0 0 / 0.08)" : "rgb(255 255 255 / 0.08)";
      tile.fillRect(random() * 256, random() * 256, 1 + random() * 2, 1 + random() * 2);
    }
  }
  // Paper stays where it is; film grain jumps with every new drawing.
  const shift = look === "rubber-hose" ? (boil * 97) % 256 : 0;
  ctx.save();
  ctx.translate(-shift, -shift);
  ctx.fillStyle = ctx.createPattern(grain, "repeat")!;
  ctx.fillRect(0, 0, W + 256, H + 256);
  ctx.restore();
  if (look !== "rubber-hose") return;
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, H * 1.05);
  vignette.addColorStop(0, "rgb(20 14 6 / 0)");
  vignette.addColorStop(1, "rgb(20 14 6 / 0.75)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}

// ---------------------------------------------------------------- Character

/** Everything that moves on the cat. A pose is data, so the timeline can key it. */
type Pose = {
  /** 0 on four legs, 1 sitting. */
  sit: number;
  /** Ground covered, which places the feet, and how much of the walk is on. */
  travel: number;
  walk: number;
  /** Squash above 1 is wide and low, below 1 long and thin. */
  squash: number;
  /** Where the head and eyes point, -1 up to 1 down; and how open the eyes are. */
  gaze: number;
  eyes: number;
  tail: number;
  /** 1 while airborne: the legs reach. */
  reach: number;
};

const STRIDE = 150;

/** A foot stays put on the ground for most of the cycle, then swings forward. */
function foot(travel: number, offset: number): Pt {
  const phase = (((travel / STRIDE + offset) % 1) + 1) % 1;
  const reach = STRIDE * 0.3;
  if (phase < 0.6) return [mix(reach, -reach, phase / 0.6), 0];
  const u = (phase - 0.6) / 0.4;
  return [mix(-reach, reach, ease.inOut(u)), -Math.sin(u * Math.PI) * 26];
}

/** The cat facing right, its feet at 0 0. */
function drawCat(pen: Pen, pose: Pose, color: string) {
  const { ctx } = pen;
  const { sit } = pose;
  const bob = Math.sin((pose.travel / STRIDE) * TAU * 2) * 5 * pose.walk;
  ctx.save();
  ctx.scale(pose.squash, 1 / pose.squash);

  const leg = (name: string, hip: Pt, home: number, offset: number, reachTo: Pt, tint: string) => {
    const step = foot(pose.travel, offset);
    const x = mix(home + step[0] * pose.walk, reachTo[0], pose.reach);
    const y = mix(step[1] * pose.walk, reachTo[1], pose.reach);
    mark(pen, name, limb(hip, [mix(hip[0], x, 0.5) - 8, mix(hip[1], y, 0.5)], [x, y - 13], 38, 25), tint);
  };
  const shade = "#c9662a";
  const back: Pt = [mix(-62, -30, sit), mix(-74, -38, sit)];
  const front: Pt = [mix(58, 40, sit), mix(-74, -82, sit)];

  // Overlap: the tip of the tail follows its root by a third of a swing.
  const root: Pt = [mix(-84, -58, sit), mix(-104, -36, sit)];
  const swing = Math.sin(pose.tail) * 26;
  const late = Math.sin(pose.tail - TAU / 3) * 44;
  mark(pen, "tail", limb(root, [root[0] - 78, root[1] + mix(-14, 34, sit) + swing], [root[0] - 92 + late * 0.5, root[1] + mix(-120, 108, sit) + late * 0.4], 30, 21), color);

  leg("far-back", [back[0] + 16, back[1]], mix(-44, -2, sit), 0.5, [-128, 6], shade);
  leg("far-front", [front[0] + 14, front[1]], mix(74, 62, sit), 0, [142, -92], shade);
  mark(pen, "body", ellipse(mix(0, -8, sit), mix(-92, -80, sit) + bob, mix(98, 78, sit), mix(47, 56, sit), mix(-0.04, -0.95, sit)), color);
  leg("near-back", back, mix(-64, -12, sit), 0, [-142, -8], color);
  leg("near-front", front, mix(56, 44, sit), 0.5, [130, -66], color);

  ctx.translate(mix(100, 46, sit), mix(-150, -178, sit) + bob * 1.4);
  ctx.rotate(pose.gaze * 0.32);
  mark(pen, "ear-far", polygon([[14, -40], [50, -88], [56, -26]], 20), shade);
  mark(pen, "ear-near", polygon([[-46, -28], [-34, -92], [4, -46]], 20), color);
  mark(pen, "head", ellipse(4, 0, 62, 51), color);
  mark(pen, "muzzle", ellipse(36, 20, 29, 19), "#ffe3bd", true);
  mark(pen, "nose", ellipse(48, 9, 9, 6), "#7a2f3a", true);
  mark(pen, "mouth", limb([46, 16], [40, 30], [26, 26], 4, 3), "#4a2430", true);
  for (const [name, x] of [["eye-near", 4], ["eye-far", 40]] as const) {
    if (pose.eyes < 0.12) {
      mark(pen, name, limb([x - 13, -10], [x, 0], [x + 13, -10], 5, 5), "#2a1c2e", true);
      continue;
    }
    mark(pen, name, ellipse(x, -12, 14, 18 * pose.eyes), "#fffaf0", true);
    mark(pen, name + "-pupil", ellipse(x + 4, -12 + pose.gaze * 7, 7, Math.min(10, 15 * pose.eyes)), "#1c1626", true);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- World

type Camera = { x: number; y: number; zoom: number };

/** Draws a layer through the camera. depth 1 moves with the action, 0 is painted on the sky. */
function layer({ ctx }: Pen, camera: Camera, depth: number, draw: () => void) {
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(mix(1, camera.zoom, depth), mix(1, camera.zoom, depth));
  ctx.translate(-camera.x * depth, -camera.y * depth);
  draw();
  ctx.restore();
}

function drawCity(pen: Pen, name: string, top: number, color: string, glow: string) {
  const random = rng(name);
  for (let i = 0, x = -900; x < 2300; i++) {
    const width = 130 + random() * 130;
    const y = top + random() * 230;
    mark(pen, name + i, polygon([[x, y], [x + width, y + random() * 24 - 12], [x + width, 1500], [x, 1500]], 60), color);
    for (let wy = y + 44; wy < y + 420; wy += 66) {
      for (let wx = x + 26; wx < x + width - 40; wx += 46) {
        if (random() < 0.3) mark(pen, name + "window", polygon([[wx, wy], [wx + 20, wy], [wx + 20, wy + 28], [wx, wy + 28]]), glow, true);
      }
    }
    x += width + random() * 24;
  }
}

function drawSky(pen: Pen, sky: string) {
  const { ctx } = pen;
  ctx.fillStyle = pen.look === "sketchbook" ? "#f6f1e4" : pen.look === "rubber-hose" ? sepia(sky) : sky;
  ctx.fillRect(0, 0, W, H);
  if (pen.look === "sketchbook") {
    ctx.fillStyle = sky;
    ctx.globalAlpha = 0.24;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }
}

function drawStars(pen: Pen, t: number) {
  const random = rng("stars");
  for (let i = 0; i < 70; i++) {
    const [x, y] = [random() * 2300 - 1000, random() * 900 - 560];
    const size = (3 + random() * 5) * (1 + 0.3 * Math.sin(t * 2 + random() * TAU));
    mark(pen, "star", polygon([[x, y - size * 1.6], [x + size, y], [x, y + size * 1.6], [x - size, y]]), "#ffeebb", true);
  }
}

function drawRoof(pen: Pen) {
  mark(pen, "chimney", polygon([[150, 610], [270, 610], [270, 860], [150, 860]]), "#6d3148");
  mark(pen, "chimney-cap", polygon([[134, 578], [286, 578], [286, 622], [134, 622]]), "#8c4058");
  mark(pen, "wall", polygon([[-760, 870], [1000, 870], [1000, 1700], [-760, 1700]], 70), "#4a2a4d");
  for (let row = 1; row >= 0; row--) {
    for (let x = -780; x < 1010; x += 90) {
      const [left, top] = [x + row * 45, 806 + row * 46];
      mark(pen, "tile" + row + x, polygon([[left, top], [left + 88, top], [left + 80, top + 54], [left + 8, top + 54]], 30), row ? "#93394d" : "#b04a58");
    }
  }
}

/** The moon lying on its back like a boat; 0 0 is the middle of its full disc. */
function drawMoon(pen: Pen, color: string) {
  const outer = ellipse(0, 0, 196, 196).length * 2;
  const points: Pt[] = [];
  for (let i = 0; i <= outer / 2; i++) {
    const a = mix(-0.42, Math.PI + 0.42, i / (outer / 2));
    points.push([Math.cos(a) * 196, Math.sin(a) * 196]);
  }
  const [tip, end] = [points.at(-1)!, points[0]!];
  for (let i = 1; i < outer / 2; i++) {
    const u = i / (outer / 2);
    points.push([mix(tip[0], end[0], u), tip[1] + Math.sin(u * Math.PI) * 170]);
  }
  mark(pen, "moon", points, color);
  mark(pen, "crater-a", ellipse(-92, 128, 17, 11, 0.5), "#e8b64a", true);
  mark(pen, "crater-b", ellipse(70, 146, 12, 8, -0.4), "#e8b64a", true);
}

/** Where the cat sits, in the moon's own coordinates. */
const SEAT = 90;

// ---------------------------------------------------------------- Timeline

/** Story beats, in seconds. Every key below refers to one. */
const AT = { stop: 3, notice: 3.4, crouch: 4.4, jump: 4.9, land: 5.8, sleep: 8.4 };
const ROOF = 806;
const MOON: Pt = [1560, 330];
const CAT = 0.92;

function drawFrame(pen: Pen, frame: number, colors: Colors) {
  const { ctx } = pen;
  // The camera moves on every frame; the drawings hold for two, as they do on film.
  const now = frame / FPS;
  const t = (Math.floor(frame / 2) * 2) / FPS;

  const camera: Camera = {
    x: key(now, [[0, 330, ease.linear], [AT.stop - 0.5, 820, ease.out], [AT.notice, 900], [AT.crouch, 1230], [AT.jump, 1240], [AT.land + 0.2, 1500, ease.out], [SECONDS, 1560]]),
    y: key(now, [[0, 640], [AT.notice, 640], [AT.crouch, 540], [AT.jump, 540], [AT.land + 0.2, 390, ease.out], [SECONDS, 372]]),
    zoom: key(now, [[0, 1.4], [AT.notice, 1.36], [AT.crouch, 1], [AT.jump, 1], [AT.land + 0.4, 1.16, ease.linear], [SECONDS, 1.42]]),
  };

  drawSky(pen, colors.sky);
  layer(pen, camera, 0.12, () => drawStars(pen, t));
  layer(pen, camera, 0.3, () => drawCity(pen, "far", 330, "#333c80", "#7f86c9"));
  layer(pen, camera, 0.55, () => drawCity(pen, "near", 560, "#3f3a78", "#ffcf5e"));

  // Landing pushes the moon down and it rocks back, so the jump has weight.
  const landed = t - AT.land;
  const moon: Pt = [MOON[0], MOON[1] + settle(landed, 1.9, 6.5) * 62 + Math.sin(t * 1.3) * 5];
  const tilt = -0.12 + settle(landed, 1.3, 4.6) * 0.16;

  const travel = key(t, [[0, 60, ease.linear], [AT.stop - 0.5, 730, ease.out], [AT.stop, 810]]);
  const pose: Pose = {
    travel,
    walk: key(t, [[AT.stop - 0.4, 1], [AT.stop, 0]]),
    sit: key(t, [[AT.land + 0.35, 0], [AT.land + 1, 1]]),
    squash:
      key(t, [[AT.crouch, 1], [AT.jump - 0.12, 1.24, ease.in], [AT.jump + 0.12, 0.84], [AT.land - 0.1, 0.94, ease.in], [AT.land + 0.1, 1.26, ease.out], [AT.land + 0.5, 1]]) +
      Math.sin(t * 2.4) * 0.012,
    gaze: key(t, [[AT.stop, 0], [AT.notice, -1, ease.linear], [AT.crouch, -1], [AT.jump, -0.4], [AT.land + 0.3, 0.3], [AT.land + 1.2, -0.3], [AT.sleep, 0.5]]),
    eyes: key(t, [[1.3, 1], [1.4, 0], [1.5, 1], [AT.stop + 0.1, 1], [AT.notice, 1.25], [AT.land + 0.2, 1.1], [AT.sleep - 0.6, 0.9], [AT.sleep, 0]]),
    tail: t * key(t, [[0, 4.2]]) - settle(landed, 1.5, 5),
    reach: key(t, [[AT.jump - 0.04, 0], [AT.jump + 0.16, 1], [AT.land - 0.22, 1], [AT.land, 0]]),
  };

  layer(pen, camera, 1, () => {
    drawRoof(pen);
    ctx.save();
    ctx.translate(moon[0], moon[1]);
    ctx.rotate(tilt);
    drawMoon(pen, colors.moon);
    if (landed >= 0) {
      ctx.translate(0, SEAT);
      ctx.scale(CAT, CAT);
      drawCat(pen, pose, colors.cat);
    }
    ctx.restore();
    if (landed >= 0) return;

    // An arc, never a straight line: even speed across, a parabola up.
    const u = clamp((t - AT.jump) / (AT.land - AT.jump));
    ctx.save();
    ctx.translate(mix(travel, moon[0], u), mix(ROOF, moon[1] + SEAT, u) - 4 * 210 * u * (1 - u));
    ctx.rotate(u > 0 ? mix(-0.75, 0.3, u) * Math.min(1, u * 6) : 0);
    ctx.scale(CAT, CAT);
    drawCat(pen, pose, colors.cat);
    ctx.restore();
  });
}

// ---------------------------------------------------------------- Film

const PIXEL = 6;
let small: OffscreenCanvas | undefined;

function render(canvas: HTMLCanvasElement, density: number, frame: number, look: Look, colors: Colors) {
  canvas.width = W * density;
  canvas.height = H * density;
  const ctx = canvas.getContext("2d")!;
  // Ten drawings of the line a second, whatever the action does.
  const boil = Math.floor(frame / 3);
  if (look === "pixel") {
    // Drawn at its true size, then enlarged with hard edges.
    small ??= new OffscreenCanvas(W / PIXEL, H / PIXEL);
    const pen: Pen = { ctx: small.getContext("2d")!, look, boil };
    pen.ctx.setTransform(1 / PIXEL, 0, 0, 1 / PIXEL, 0, 0);
    drawFrame(pen, frame, colors);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
    return;
  }
  const pen: Pen = { ctx, look, boil };
  ctx.setTransform(density, 0, 0, density, 0, 0);
  drawFrame(pen, frame, colors);
  finish(pen);
}

export default function Cartoon() {
  const { frame } = useTicker();
  const resolution = useResolution();
  let surface: SceneNode | undefined;

  createEffect(() => {
    render(surface!.element!, resolution(), frame(), look, { cat: catColor, sky: skyColor, moon: moonColor });
  });

  return (
    <stage camera={[0.4, 0, 0, 0.4, 85, 150]}>
      <scene id="cartoon" name="Cartoon" width={W} height={H} fill="#232a63" active>
        <surface name="Film" width={W} height={H} start={0} end={SECONDS} ref={surface} />
      </scene>
    </stage>
  );
}
