import { BarChart } from "./bar-chart";

/** @inspect color path="Colours/Bars" */
const barColor = "#F8F8F8";

/** @inspect color path="Colours/Labels" */
const labelColor = "#A4A4A4";

export default function BarChartDemo() {
  return (
    <stage background="#000000">
      <scene name="Bar chart demo" width={1920} height={1080} fill="#000000" active>
        <BarChart
          width={1920}
          height={1080}
          start={0}
          end={5}
          bars={[
            { label: "Q1", value: 42 },
            { label: "Q2", value: 68 },
            { label: "Q3", value: 84 },
            { label: "Q4", value: 96 },
          ]}
          maxValue={100}
          color={barColor}
          labelColor={labelColor}
        />
      </scene>
      <scene name="Bar chart demo — vertical" width={1080} height={1920} fill="#000000">
        <BarChart
          width={1080}
          height={1920}
          start={0}
          end={5}
          bars={[
            { label: "Q1", value: 42 },
            { label: "Q2", value: 68 },
            { label: "Q3", value: 84 },
            { label: "Q4", value: 96 },
          ]}
          maxValue={100}
          color={barColor}
          labelColor={labelColor}
        />
      </scene>
    </stage>
  );
}
