// SPDX-License-Identifier: MPL-2.0
export default function Port() {
  return (
    <stage id="stage1">
      <scene id="port" active width={1280} height={720} workarea={[0, 4]} fill="#7cd3d1">
        <ellipse id="ellipse1" x={930} y={90} width={180} height={180} fill="#fff3b5" />
        <rect id="rect1" y={506} width={1280} height={214} fill="#184569" />
        <path id="path1" x={265} y={451} width={600} height={110} d="M0 0 H600 L480 110 H91 Z" fill="#eb5941" />
        <path id="sail" x={390} y={75} width={270} height={350} d="M270 0 V350 H0 Z" fill="#fffae6" />
        <rect id="rect2" width={1280} height={720} fill="#454166" opacity={0.1} />
      </scene>
    </stage>
  );
}
