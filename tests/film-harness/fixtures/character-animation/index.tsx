// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Skater() {
  const { frame } = useTicker();
  const travel = () => 640 * frame() / 119;
  const armX = () => 155 + travel();
  return (
    <stage id="stage1">
      <scene id="skate" active width={1280} height={720} workarea={[0, 4]} fill="#d2edf2">
        <rect id="rect1" y={594} width={1280} height={126} fill="#7fb7c9" />
        <rect id="arm" x={armX()} y={298} width={134} height={56} cornerRadius={28} fill="#ca532c" />
        <group id="group1" x={travel()}>
          <ellipse id="ellipse1" x={264} y={115} width={168} height={174} fill="#382d43" />
          <ellipse id="ellipse2" x={375} y={177} width={30} height={36} fill="#fff7cd" />
          <rect id="coat" x={260} y={264} width={175} height={202} cornerRadius={54} fill="#ff8045" />
          <rect id="rect2" x={305} y={450} width={75} height={110} fill="#382d43" />
          <rect id="rect3" x={215} y={547} width={275} height={24} cornerRadius={12} fill="#185971" />
          <ellipse id="ellipse3" x={254} y={569} width={34} height={34} fill="#382d43" />
          <ellipse id="ellipse4" x={409} y={569} width={34} height={34} fill="#382d43" />
        </group>
      </scene>
    </stage>
  );
}
