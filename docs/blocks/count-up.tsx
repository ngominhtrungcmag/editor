import { parseTime, useTicker } from "@diffusionstudio/jsx";
import type { Time } from "@diffusionstudio/jsx";
import { frameMetrics, interpolateExact, progressAt } from "./motion-math";

export type CountUpProps = {
  width: number;
  height: number;
  start: Time;
  end: Time;
  from: number;
  to: number;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  color?: string;
  fontSize?: number;
};

function formatNumber(value: number, decimals: number): string {
  const places = Math.max(0, Math.floor(decimals));
  const scale = 10 ** places;
  const rounded = Math.round(value * scale) / scale;
  return rounded.toLocaleString("en-US", {
    useGrouping: true,
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });
}

export function CountUp(props: CountUpProps) {
  const { time } = useTicker();
  const metrics = frameMetrics(props.width, props.height);
  const startSeconds = parseTime(props.start) ?? 0;
  const durationSeconds = Math.max(0.001, (parseTime(props.end) ?? startSeconds) - startSeconds);
  const fontSize = props.fontSize ?? 144 * metrics.scale;
  const progress = () => progressAt(time(), startSeconds, startSeconds + durationSeconds, 1.4);
  const value = () => interpolateExact(props.from, props.to, progress());

  return (
    <text
      name="Count-up value"
      start={props.start}
      end={props.end}
      x={metrics.left}
      y={metrics.top}
      width={metrics.right - metrics.left}
      height={metrics.bottom - metrics.top}
      textAlign="left"
      textBaseline="middle"
      fontFamily="Geist Mono"
      fontSize={fontSize}
      fontWeight={600}
      color={props.color ?? "#F8F8F8"}
    >
      {`${props.prefix ?? ""}${formatNumber(value(), props.decimals ?? 0)}${props.suffix ?? ""}`}
    </text>
  );
}
