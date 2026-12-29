// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Junction() {
  const { frame } = useTicker();
  const destinationY = 200;
  const length = () => 420 * (1 - Math.max(0, 1 - frame() / 60) ** 2);
  return (
    <stage id="stage1">
      <scene id="junction" active width={1280} height={720} workarea={[0, 4]} fill="#14253d">
        <ellipse id="ellipse1" x={118} y={260} width={200} height={200} fill="#e7e4da" />
        <ellipse id="ellipse2" x={940} y={100} width={200} height={200} fill="#29d6ac" />
        <rect id="rect1" x={940} y={420} width={200} height={200} fill="#ff6471" />
        <rect id="rect2" x={318} y={351} width={153} height={18} fill="#ffcf68" />
        <rect id="rect3" x={453} y={Math.min(360, destinationY) - 9} width={18} height={178} fill="#ffcf68" />
        <rect id="rect4" x={462} y={destinationY - 9} width={10 + length()} height={18} fill="#ffcf68" />
        <path id="arrow" x={460 + length()} y={destinationY - 40} width={60} height={80}
          d="M0 0 L60 40 L0 80 Z" fill="#ffcf68" />
      </scene>
    </stage>
  );
}
