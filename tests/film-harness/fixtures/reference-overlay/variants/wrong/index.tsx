// SPDX-License-Identifier: MPL-2.0
import { useTicker } from "@orbital/jsx";

export default function Sunset() {
  const { frame } = useTicker();
  return (
    <stage id="stage1">
      <scene id="sunset" active width={1280} height={720} workarea={[0, 4]} fill="#f5896a">
        <ellipse id="sun" x={480} y={70 + frame()} width={320} height={320} fill="#fff09a" />
        <rect id="rect1" y={418} width={1280} height={302} fill="#36658e" />
        <rect id="rect2" x={520} y={468} width={240} height={14} fill="#ffd689" />
        <rect id="rect3" x={560} y={517} width={160} height={11} fill="#ffd689" />
        <image id="still" src="references/reference.png" width={1280} height={720} />
      </scene>
    </stage>
  );
}
