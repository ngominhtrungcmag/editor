import { createMemo } from "solid-js";
import { useTicker } from "@orbital/jsx";
const D=120;
export default function Fixture() {
  const { frame } = useTicker();
  const p=createMemo(()=>Math.min(1,Math.max(0,frame()/119)));
  return <stage camera={[0.5,0,0,0.5,0,0]} id="stage">
    <scene name="Benchmark" width={1280} height={720} fill="#10151f" active id="scene">
      <text x={64} y={52} width={900} height={70} fontFamily="Inter" fontSize={46} color="#f5f7fb" id="title">BENCHMARK</text>
      <rect x={120} y={260} width={180} height={120} fill="#4cc9f0" id="subject"/>
      <rect x={360} y={260} width={180} height={120} fill="#f72585" id="other"/>
      <rect x={80} y={610} width={1120} height={8} fill="#fca311" id="track"/>
    </scene>
  </stage>;
}
