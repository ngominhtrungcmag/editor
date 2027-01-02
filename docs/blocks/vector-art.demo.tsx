import { LinearFill, RadialFill, Vector } from "./vector-art";

/** @inspect color path="Colours/Dark" */
const dark = "#101B2E";
/** @inspect color path="Colours/Light" */
const light = "#FFE0A3";
/** @inspect color path="Colours/Accent" */
const accent = "#FF916D";

export default function VectorArtDemo() {
  return (
    <stage>
      <scene name="Vector art demo" width={1280} height={720} fill={dark} active>
        <rect width={1280} height={720} start={0} end={3}>
          <RadialFill cx={0.38} cy={0.5} colors={["#304461", dark]} />
        </rect>
        <Vector shape="diamond" x={360} y={190} width={340} height={340} start={0} end={3}>
          <LinearFill x1={0} y1={0} x2={1} y2={1} colors={[light, accent]} />
        </Vector>
        <Vector shape="check" x={442} y={293} width={176} height={134}
          start={0.25} end={3} stroke={dark} strokeWidth={18} draw={0.8} />
        <Vector shape="arrow" x={760} y={326} width={142} height={68}
          start={1} end={3} fill={light} />
      </scene>
    </stage>
  );
}
