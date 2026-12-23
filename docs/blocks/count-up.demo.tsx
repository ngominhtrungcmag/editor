import { CountUp } from "./count-up";

/** @inspect number path="Value/From" min=0 max=1000 step=1 */
const fromValue = 0;

/** @inspect number path="Value/To" min=0 max=1000 step=1 */
const toValue = 428;

/** @inspect color path="Colours/Value" */
const valueColor = "#F8F8F8";

export default function CountUpDemo() {
  return (
    <stage background="#000000">
      <scene name="Count-up demo" width={1920} height={1080} fill="#000000" active>
        <CountUp
          width={1920}
          height={1080}
          start={0}
          end={4}
          from={fromValue}
          to={toValue}
          suffix=" units"
          color={valueColor}
        />
      </scene>
      <scene name="Count-up demo — vertical" width={1080} height={1920} fill="#000000">
        <CountUp
          width={1080}
          height={1920}
          start={0}
          end={4}
          from={fromValue}
          to={toValue}
          suffix=" units"
          color={valueColor}
        />
      </scene>
    </stage>
  );
}
