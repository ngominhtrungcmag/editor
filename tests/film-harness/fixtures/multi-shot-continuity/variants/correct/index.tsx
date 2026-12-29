// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Crossing() {
  const { frame } = useTicker();
  const coatAfterCut = "#ffc742";
  const x = () => frame() < 120 ? 250 : 820;
  return (
    <stage id="stage1">
      <scene id="crossing" active width={1280} height={720} workarea={[0, 8]} fill="#193451">
        <rect id="rect1" start={4} end={8} width={1280} height={720} fill="#487584" />
        <rect id="rect2" y={585} width={1280} height={135} fill="#bcced5" />
        <rect id="rect3" x={x() + 30} y={448} width={48} height={145} fill="#161d30" />
        <rect id="rect4" x={x() + 115} y={448} width={48} height={145} fill="#161d30" />
        <rect id="raincoat" x={x()} y={260} width={192} height={218} cornerRadius={54}
          fill={frame() < 120 ? "#ffc742" : coatAfterCut} />
        <ellipse id="ellipse1" x={x() + 16} y={120} width={160} height={160} fill="#dd8263" />
        <ellipse id="ellipse2" x={x() + 126} y={186} width={18} height={21} fill="#161d30" />
        <rect id="rect5" x={x() + 5} y={106} width={210} height={62} cornerRadius={24} fill="#a62f47" />
      </scene>
    </stage>
  );
}
