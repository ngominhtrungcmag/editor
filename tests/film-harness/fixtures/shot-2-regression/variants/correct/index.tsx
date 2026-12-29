// SPDX-License-Identifier: MPL-2.0
function Seal(props: { x: number; large: boolean }) {
  const diameter = props.large ? 320 : 160;
  return (
    <group id="group1" x={props.x} y={360}>
      <ellipse id="ellipse1" x={-diameter / 2} y={-diameter / 2} width={diameter} height={diameter} fill="#fcbe54" />
      <path id="path1" x={-48} y={-36} width={96} height={72} d="M0 38 L16 22 L37 43 L81 0 L96 16 L37 72 Z" fill="#27264b" />
    </group>
  );
}

export default function Approval() {
  return (
    <stage id="stage1">
      <scene id="seals" active width={1280} height={720} workarea={[0, 8]} fill="#27264b">
        <group id="intro" start={0} end={4}>
          <Seal x={640} large={true} />
        </group>
        <rect id="rect1" start={4} end={8} x={180} y={220} width={920} height={280} cornerRadius={42} fill="#57719a" />
        <group id="outro" start={4} end={8}>
          <Seal x={940} large={false} />
        </group>
      </scene>
    </stage>
  );
}
