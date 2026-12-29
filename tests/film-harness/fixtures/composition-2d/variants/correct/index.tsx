// SPDX-License-Identifier: MPL-2.0
export default function Lookout() {
  const x = 427;
  const y = 240;
  return (
    <stage id="stage1">
      <scene id="lookout" active width={1280} height={720} workarea={[0, 4]} fill="#f6bc79">
        <ellipse id="ellipse1" x={850} y={136} width={216} height={216} fill="#ffe8ad" />
        <rect id="rect1" y={400} width={1280} height={320} fill="#327880" />
        <rect id="rect2" x={x - 178} y={y + 126} width={356} height={600} cornerRadius={130} fill="#213247" />
        <ellipse id="head" x={x - 115} y={y - 140} width={230} height={280} fill="#8b442e" />
        <ellipse id="ellipse2" x={x + 46} y={y - 20} width={23} height={26} fill="#211927" />
        <rect id="rect3" x={x - 132} y={y - 150} width={304} height={108} cornerRadius={48} fill="#c34229" />
      </scene>
    </stage>
  );
}
