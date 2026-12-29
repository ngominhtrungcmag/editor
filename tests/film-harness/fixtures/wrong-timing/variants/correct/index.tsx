// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Downbeat() {
  const { frame } = useTicker();
  const cue = 45;
  return (
    <stage id="stage1">
      <scene id="pulse" active width={1280} height={720} workarea={[0, 4]} fill="#202034">
        <rect id="rect1" x={180} y={460} width={920} height={12} fill="#76758a" />
        <rect id="rect2" x={180} y={460} width={8 + 912 * Math.min(frame() / 45, 1)} height={12} fill="#ffba61" />
        <ellipse id="ellipse1" x={1076} y={442} width={48} height={48} fill="#ffba61" />
        <text id="beat" start={`${cue}f`} end="120f" x={290} y={214} width={700} height={200}
          fontFamily="Arial" fontWeight="bold" fontSize={155} textAlign="center" color="#fff3cd">NOW</text>
      </scene>
    </stage>
  );
}
