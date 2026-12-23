import { For } from "solid-js";
import { parseTime, useTicker } from "@diffusionstudio/jsx";
import type { Time } from "@diffusionstudio/jsx";
import { fitTitleLayout, frameMetrics, staggeredProgress } from "./motion-math";

export type KineticTitleProps = {
  width: number;
  height: number;
  start: Time;
  end: Time;
  words: readonly string[];
  lines?: readonly string[];
  color?: string;
  fontSize?: number;
  fontFamily?: string;
};

export function KineticTitle(props: KineticTitleProps) {
  const { time } = useTicker();
  const metrics = frameMetrics(props.width, props.height);
  const startSeconds = parseTime(props.start) ?? 0;
  const endSeconds = parseTime(props.end) ?? startSeconds;
  const layout = fitTitleLayout(
    props.lines?.length ? props.lines : [props.words.join(" ")],
    metrics.right - metrics.left,
    metrics.bottom - metrics.top,
    props.fontSize ?? 96 * metrics.scale,
  );
  const title = layout.lines.join("\n");
  const ranges = [...title.matchAll(/\S+/g)].map((match, index) => ({
    start: match.index,
    end: match.index + match[0].length,
    index,
  }));
  // One stagger early, so the first word is already readable on the first frame.
  const reveal = (index: number) =>
    staggeredProgress(time(), startSeconds, endSeconds, index - 1, ranges.length, 1.4);

  return (
    <text
      name="Kinetic title"
      start={props.start}
      end={props.end}
      x={metrics.left}
      y={metrics.top}
      width={metrics.right - metrics.left}
      height={metrics.bottom - metrics.top}
      textAlign="left"
      textBaseline="bottom"
      fontFamily={props.fontFamily ?? "Geist"}
      fontSize={layout.fontSize}
      fontWeight={600}
    >
      {/* No colour on the text itself: it would draw under the fading words. */}
      {title}
      <For each={ranges}>
        {(range) => (
          <textRange start={range.start} end={range.end}>
            <solidPaint color={props.color ?? "#F8F8F8"} opacity={reveal(range.index)} />
          </textRange>
        )}
      </For>
    </text>
  );
}
