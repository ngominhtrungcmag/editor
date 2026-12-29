// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Approach() {
  const { frame } = useTicker();
  const zoom = () => 1 - 0.5 * frame() / 119;
  return (
    <stage id="stage1">
      <scene id="approach" active width={1280} height={720} workarea={[0, 4]} fill="#182249">
        <group id="group1" x={640} y={360} scale={zoom()}>
          <ellipse id="moon" x={-136} y={-160} width={272} height={272} fill="#fff1b2" />
          <ellipse id="ellipse1" x={-81} y={-112} width={64} height={64} fill="#eed38e" />
          <ellipse id="ellipse2" x={38} y={-32} width={38} height={38} fill="#eed38e" />
          <ellipse id="satellite" x={240} y={-16} width={32} height={32} fill="#ff7862" />
          <path id="path1" x={-1320} y={70} width={2640} height={720} fill="#436b93"
            d="M0 190 L710 52 L1250 170 L1680 0 L2640 170 V720 H0 Z" />
        </group>
      </scene>
    </stage>
  );
}
