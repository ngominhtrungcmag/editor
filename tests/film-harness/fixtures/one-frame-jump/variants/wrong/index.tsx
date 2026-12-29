// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Bowling() {
  const { frame } = useTicker();
  const x = () => 100 + frame() * 8 + (frame() === 61 ? 280 : 0);
  return (
    <stage id="stage1">
      <scene id="lane" active width={1280} height={720} workarea={[0, 4]} fill="#234054">
        <rect id="rect1" y={410} width={1280} height={310} fill="#e5a267" />
        <rect id="rect2" y={470} width={1280} height={10} fill="#b6744a" />
        <ellipse id="ball" x={x()} y={266} width={144} height={144} fill="#f04e51" />
        <ellipse id="ellipse1" x={x() + 32} y={293} width={30} height={23} fill="#ffb599" />
      </scene>
    </stage>
  );
}
