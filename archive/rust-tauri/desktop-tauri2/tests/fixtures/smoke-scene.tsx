export default function Project() {
  return (
    <stage id="stage" background="#161616">
      <scene id="scene" width={160} height={96} workarea={[0, 0.5]} active>
        <rect id="card" x={0} y={0} width={160} height={96} end={0.5}>
          <htmlPaint>
            <div style={{ width: "100%", height: "100%", display: "flex" }}>
              <div style={{ width: "50%", height: "100%", background: "#ed20aa" }} />
              <style>{".smoke-badge::before { content: ''; display: block; width: 100%; height: 100%; background: #25d9e5 }"}</style>
              <div className="smoke-badge" style={{ width: "50%", height: "100%" }} />
            </div>
          </htmlPaint>
        </rect>
        <audio id="synthetic-audio" src="smoke.wav" x={0} y={0} width={1} height={1} end={0.5} />
      </scene>
    </stage>
  );
}
