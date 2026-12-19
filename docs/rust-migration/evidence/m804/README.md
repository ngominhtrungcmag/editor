# M8.04 Agent Chat sidecar

baseline_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
candidate_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
branch: codex-m8-04
platform: macOS arm64, Node 26.15.1, Bun 1.4.5
scope: `apps/desktop-tauri2/src/bridge.rs`, `apps/desktop-tauri2/src/sidecar.rs`, `apps/desktop-tauri2/sidecar/bootstrap.mjs`, `apps/desktop-tauri2/sidecar/chat.ts`, `scripts/tauri2/chat.test.mjs`
commands:
  - `node --test scripts/tauri2/chat.test.mjs`
  - `node --check apps/desktop-tauri2/sidecar/bootstrap.mjs`
tests: PASS — compiled host fixture authorizes, streams, reconnects, cancels and shuts down
parity: PASS for the local fake harness contract; no provider call was made
benchmark: NONE — no live provider or packaged GUI measurement
rollback: PASS — existing browser/Electron agent host remains the fallback
decision: HOLD
blockers: live provider and packaged clean-account GUI replay were not run
next_action: rerun the fixture and packaged smoke in the clean distribution environment, then exercise one permitted provider through the same endpoint

The existing implementation lazily starts the agent host on `agent-chat.endpoint`, validates loopback origin and session token, streams WebSocket events, reconnects to stored chat state, interrupts an active turn, and shuts down cleanly. The fixture uses the fake harness and does not send credentials or paid requests.
