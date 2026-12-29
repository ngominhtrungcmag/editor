// SPDX-License-Identifier: MPL-2.0
export default function Watch() {
  const left = -108;
  return (
    <stage id="stage1">
      <scene id="watch" active width={1280} height={720} workarea={[0, 4]} fill="#173c45">
        <rect id="rect1" x={left + 120} width={228} height={720} fill="#b1673c" />
        <ellipse id="rim" x={left} y={126} width={468} height={468} fill="#ffc666" />
        <ellipse id="ellipse1" x={left + 22} y={148} width={424} height={424} fill="#ffefd6" />
        <rect id="rect2" x={left + 224} y={206} width={20} height={162} fill="#173c45" />
        <rect id="rect3" x={left + 224} y={350} width={130} height={20} fill="#173c45" />
        <ellipse id="ellipse2" x={left + 214} y={340} width={40} height={40} fill="#de5342" />
      </scene>
    </stage>
  );
}
