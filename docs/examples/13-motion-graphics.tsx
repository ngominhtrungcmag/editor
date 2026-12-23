/* Eight seconds of motion graphics from native nodes: a kinetic title, bars that
 * grow from data, a trend line that draws itself and a counter.
 *
 *   cp examples/13-motion-graphics.tsx ~/Projects/motion-graphics/index.tsx
 *   diffusion open ~/Projects/motion-graphics
 *
 * Titles, bars and lines are elements with keyframes, so each one stays editable
 * on the canvas and the timeline. Only the counter needs the ticker. The figures
 * are sample data.
 */

import { For } from "solid-js";
import { useTicker } from "@diffusionstudio/jsx";

/** @inspect color path="Colors/Accent" */
const accent = "#ff5a36";

/** @inspect color path="Colors/Ink" */
const ink = "#17161c";

/** @inspect font path="Typography/Font" */
const font = "Inter";

const TITLE = ["Small", "steps", "add up"];
const DATA = [12, 19, 27, 41, 58, 84];

const SNAPPY_OUT = "cubicBezier(0,0.6,0.4,1)";
const EXPO_OUT = "cubicBezier(0,1,0,1)";
const SNAPPY_IN = "cubicBezier(0.6,0,1,0.4)";

const CUT = 2.4;
const BASE = 900;
const LEFT = 180;
const STEP = 270;
const BAR = 190;
const height = (value: number) => value * 7;

const LINE = DATA.map((value, i) => (i ? "L" : "M") + (LEFT + BAR / 2 + i * STEP) + " " + (BASE - height(value) - 90)).join(" ");

export default function MotionGraphics() {
  const { time } = useTicker();
  // The counter arrives with the last bar.
  const count = () => {
    const u = Math.min(1, Math.max(0, (time() - CUT - 0.3) / 1.6));
    return Math.round(DATA.at(-1)! * (1 - (1 - u) ** 3));
  };

  return (
    <stage camera={[0.4, 0, 0, 0.4, 85, 150]}>
      <scene id="motion-graphics" name="Motion graphics" width={1920} height={1080} fill="#f4f0e8" active>
        <For each={TITLE}>
          {(word, i) => (
            <text x={LEFT} y={190 + i() * 230} width={1600} height={230} fontFamily={font} fontSize={220} fontWeight={800} letterSpacing={-8} color={i() === 2 ? accent : ink} start={i() * 0.22} end={CUT}>
              {word}
              <keyframeTrack property="x">
                <keyframe time={0} value={LEFT - 700} easing={SNAPPY_OUT} />
                <keyframe time={0.5} value={LEFT} easing="linear" />
                <keyframe time={CUT - 0.45 - i() * 0.22} value={LEFT + 60} easing={SNAPPY_IN} />
                <keyframe time={CUT - i() * 0.22} value={2100} />
              </keyframeTrack>
              <keyframeTrack property="opacity">
                <keyframe time={0} value={0} />
                <keyframe time={0.12} value={1} />
              </keyframeTrack>
            </text>
          )}
        </For>

        <For each={DATA}>
          {(value, i) => (
            <rect x={LEFT + i() * STEP} y={BASE - height(value)} width={BAR} height={height(value)} fill={i() === DATA.length - 1 ? accent : ink} start={CUT + i() * 0.1} end={8}>
              <keyframeTrack property="y">
                <keyframe time={0} value={BASE - 1} easing={EXPO_OUT} />
                <keyframe time={1.1} value={BASE - height(value)} />
              </keyframeTrack>
              <keyframeTrack property="height">
                <keyframe time={0} value={1} easing={EXPO_OUT} />
                <keyframe time={1.1} value={height(value)} />
              </keyframeTrack>
            </rect>
          )}
        </For>

        <path x={0} y={0} width={1920} height={1080} d={LINE} start={CUT + 0.7} end={8}>
          <stroke color={accent} width={10} cap="round" join="round" />
          <keyframeTrack property="trimEnd">
            <keyframe time={0} value={0} easing="cubicBezier(0.7,0,0.3,1)" />
            <keyframe time={1.5} value={1} />
          </keyframeTrack>
        </path>

        <text x={LEFT} y={130} width={900} height={260} fontFamily={font} fontSize={240} fontWeight={800} letterSpacing={-10} color={ink} start={CUT + 0.2} end={8}>
          {String(count()) + "%"}
          <animation type="slideUp" duration={0.5} />
        </text>
      </scene>
    </stage>
  );
}
