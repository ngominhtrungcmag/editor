import { LogoSting } from "./logo-sting";

/** @inspect text path="Content/Wordmark" */
const wordmark = "ORBITAL";

/** @inspect color path="Colours/Text" */
const textColor = "#F8F8F8";

export default function LogoStingDemo() {
  return (
    <stage background="#000000">
      <scene name="Logo sting demo" width={1920} height={1080} fill="#000000" active>
        <LogoSting
          width={1920}
          height={1080}
          start={0}
          end={4}
          src="logo-sting-mark.svg"
          wordmark={wordmark}
          textColor={textColor}
        />
      </scene>
      <scene name="Logo sting demo — vertical" width={1080} height={1920} fill="#000000">
        <LogoSting
          width={1080}
          height={1920}
          start={0}
          end={4}
          src="logo-sting-mark.svg"
          wordmark={wordmark}
          textColor={textColor}
        />
      </scene>
    </stage>
  );
}
