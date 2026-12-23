import { parseTime, useTicker } from "@diffusionstudio/jsx";
import type { Time } from "@diffusionstudio/jsx";
import { frameMetrics, progressAt } from "./motion-math";

export type LogoStingProps = {
  width: number;
  height: number;
  start: Time;
  end: Time;
  src: string;
  wordmark: string;
  textColor?: string;
};

export function LogoSting(props: LogoStingProps) {
  const { time } = useTicker();
  const metrics = frameMetrics(props.width, props.height);
  const startSeconds = parseTime(props.start) ?? 0;
  const durationSeconds = Math.max(0.001, (parseTime(props.end) ?? startSeconds) - startSeconds);
  const reveal = () => progressAt(time(), startSeconds, startSeconds + durationSeconds, 0.45);
  const logoSize = Math.min(320 * metrics.scale, metrics.right - metrics.left, (metrics.bottom - metrics.top) * 0.36);
  const logoX = (metrics.left + metrics.right - logoSize) / 2;
  const logoY = metrics.top + (metrics.bottom - metrics.top) * 0.22;
  const wordmarkY = logoY + logoSize + 48 * metrics.scale;

  return (
    <>
      <image
        name="Logo mark"
        src={props.src}
        start={props.start}
        end={props.end}
        x={Math.round(logoX)}
        y={Math.round(logoY)}
        width={Math.round(logoSize)}
        height={Math.round(logoSize)}
        objectFit="contain"
        offsetY={Math.round((1 - reveal()) * 32 * metrics.scale)}
      />
      <text
        name="Logo wordmark"
        start={props.start}
        end={props.end}
        x={metrics.left}
        y={Math.round(wordmarkY)}
        width={metrics.right - metrics.left}
        height={96 * metrics.scale}
        textAlign="center"
        textBaseline="top"
        fontFamily="Geist"
        fontSize={72 * metrics.scale}
        fontWeight={600}
        color={props.textColor ?? "#F8F8F8"}
        offsetY={Math.round((1 - reveal()) * 48 * metrics.scale)}
      >
        {props.wordmark}
      </text>
    </>
  );
}
