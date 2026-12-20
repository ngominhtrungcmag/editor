import { createMemo } from "solid-js";
import { useTicker } from "@orbital/jsx";

const DURATION_FRAMES = 90;

export default function OrbitalBasicFixture() {
  const { frame } = useTicker();

  const progress = createMemo(() => Math.min(1, Math.max(0, frame() / (DURATION_FRAMES - 1))));
  const barWidth = createMemo(() => Math.round(120 + progress() * 920));
  const boxX = createMemo(() => Math.round(80 + progress() * 640));

  return (
    <stage camera={[0.5, 0, 0, 0.5, 0, 0]} id="ms0xmz">
      <scene name="OrbitalBasic" width={1280} height={720} fill="#10121a" active id="wval4n">
        <text x={80} y={72} width={900} height={64} fontSize={48} fontFamily="Inter" color="#FFFFFF" id="alsbhm">
          Orbital Basic Fixture
        </text>
        <image src="images/badge.svg" x={1072} y={56} width={128} height={128} id="bpykhp" />
        <rect x={boxX()} y={260} width={160} height={160} cornerRadius={24} fill="#6E56CF" id="35r0a5" />
        <rect x={80} y={600} width={barWidth()} height={16} cornerRadius={8} fill="#6E56CF" id="bbt8ow" />
      </scene>
    </stage>
  );
}
