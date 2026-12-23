import { KineticTitle } from "./kinetic-title";

/** @inspect text path="Content/Words" */
const titleWords = "Make the frame move";

/** @inspect color path="Colours/Text" */
const textColor = "#F8F8F8";

export default function KineticTitleDemo() {
  return (
    <stage background="#000000">
      <scene name="Kinetic title demo" width={1920} height={1080} fill="#000000" active>
        <KineticTitle
          width={1920}
          height={1080}
          start={0}
          end={5}
          words={titleWords.split(" ")}
          color={textColor}
        />
      </scene>
      <scene name="Kinetic title demo — vertical" width={1080} height={1920} fill="#000000">
        <KineticTitle
          width={1080}
          height={1920}
          start={0}
          end={5}
          lines={["Make the", "frame move"]}
          words={titleWords.split(" ")}
          color={textColor}
        />
      </scene>
    </stage>
  );
}
