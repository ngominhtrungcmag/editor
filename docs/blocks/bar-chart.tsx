import { For } from "solid-js";
import { parseTime, useTicker } from "@diffusionstudio/jsx";
import type { Time } from "@diffusionstudio/jsx";
import { barHeight, chartMaximum, frameMetrics, staggeredProgress, validateBarValues } from "./motion-math";

export type BarChartDatum = {
  label: string;
  value: number;
};

export type BarChartProps = {
  width: number;
  height: number;
  start: Time;
  end: Time;
  bars: readonly BarChartDatum[];
  maxValue?: number;
  color?: string;
  labelColor?: string;
  valueColor?: string;
  showValues?: boolean;
};

type BarEntry = BarChartDatum & { index: number };

export function BarChart(props: BarChartProps) {
  const { time } = useTicker();
  validateBarValues(props.bars);
  const metrics = frameMetrics(props.width, props.height);
  const startSeconds = parseTime(props.start) ?? 0;
  const durationSeconds = Math.max(0.001, (parseTime(props.end) ?? startSeconds) - startSeconds);
  const maximum = chartMaximum(props.bars, props.maxValue);
  const gap = 24 * metrics.scale;
  const valueBoxHeight = 40 * metrics.scale;
  const valueGap = 12 * metrics.scale;
  const chartTop = metrics.top + 112 * metrics.scale + valueBoxHeight + valueGap;
  const chartBottom = metrics.bottom - 88 * metrics.scale;
  const chartHeight = Math.max(1, chartBottom - chartTop);
  const slotWidth = props.bars.length > 0
    ? (metrics.right - metrics.left - gap * (props.bars.length - 1)) / props.bars.length
    : 0;
  const barWidth = Math.max(1, slotWidth * 0.64);
  const entries: BarEntry[] = props.bars.map((bar, index) => ({ ...bar, index }));
  const showValues = props.showValues ?? true;
  const fontSizeForSlot = (text: string, baseSize: number) =>
    Math.min(baseSize, Math.max(12 * metrics.scale, slotWidth / (Math.max(1, text.length) * 0.62)));
  const barProgress = (index: number) => () =>
    staggeredProgress(time(), startSeconds, startSeconds + durationSeconds, index, entries.length, 1.2);

  return (
    <>
      <rect
        name="Chart baseline"
        start={props.start}
        end={props.end}
        x={metrics.left}
        y={chartBottom}
        width={metrics.right - metrics.left}
        height={Math.max(2, Math.round(2 * metrics.scale))}
        fill="#A4A4A4"
        opacity={0.35}
      />
      <For each={entries}>
        {(bar) => {
          const progress = barProgress(bar.index);
          const height = () => barHeight(bar.value, maximum, chartHeight, progress());
          const x = metrics.left + bar.index * (slotWidth + gap) + (slotWidth - barWidth) / 2;
          const valueBoxY = () => Math.max(
            metrics.top + 112 * metrics.scale,
            chartBottom - height() - valueGap - valueBoxHeight,
          );
          const valueFontSize = fontSizeForSlot(bar.value.toLocaleString("en-US"), 32 * metrics.scale);
          const labelFontSize = fontSizeForSlot(bar.label, 32 * metrics.scale);
          return (
            <>
              <rect
                name={`Bar — ${bar.label}`}
                start={props.start}
                end={props.end}
                x={Math.round(x)}
                y={Math.round(chartBottom - height())}
                width={Math.round(barWidth)}
                height={height()}
                fill={props.color ?? "#F8F8F8"}
              />
              {showValues ? (
                <text
                  name={`Bar value — ${bar.label}`}
                  start={props.start}
                  end={props.end}
                  x={Math.round(metrics.left + bar.index * (slotWidth + gap))}
                  y={Math.round(valueBoxY())}
                  width={Math.round(slotWidth)}
                  height={valueBoxHeight}
                  textAlign="center"
                  textBaseline="bottom"
                  fontFamily="Geist Mono"
                  fontSize={valueFontSize}
                  fontWeight={500}
                  color={props.valueColor ?? "#F8F8F8"}
                >
                  {bar.value.toLocaleString("en-US")}
                </text>
              ) : null}
              <text
                name={`Bar label — ${bar.label}`}
                start={props.start}
                end={props.end}
                x={Math.round(metrics.left + bar.index * (slotWidth + gap))}
                y={chartBottom + 24 * metrics.scale}
                width={Math.round(slotWidth)}
                height={48 * metrics.scale}
                textAlign="center"
                textBaseline="top"
                fontFamily="Geist Mono"
                fontSize={labelFontSize}
                fontWeight={500}
                color={props.labelColor ?? "#A4A4A4"}
              >
                {bar.label}
              </text>
            </>
          );
        }}
      </For>
    </>
  );
}
