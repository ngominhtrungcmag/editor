// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function TakeOff() {
  const { frame } = useTicker();
  const slide = () => 160 * Math.max(0, 1 - frame() / 40) ** 3;
  const launchX = 1150;
  return (
    <stage id="stage1">
      <scene id="launch" active width={1280} height={720} workarea={[0, 4]} fill="#251945">
        <text id="ready" x={130 + slide()} y={270} width={480} height={180} fontSize={124}
          fontFamily="Arial" fontWeight="bold" color="#f9ede2">READY</text>
        <text id="go" x={launchX - slide()} y={270} width={370} height={180} fontSize={124}
          fontFamily="Arial" fontWeight="bold" color="#f65b49">GO!</text>
        <rect id="rect1" x={130} y={486} width={930 - slide()} height={10} fill="#f65b49" />
      </scene>
    </stage>
  );
}
