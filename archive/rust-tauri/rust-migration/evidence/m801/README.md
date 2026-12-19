# M8.01 — Tauri project handoff and local JSON imports

baseline_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
candidate_sha: NONE — packaged replay used the existing local product bundle; executable fingerprint below
branch: codex-m8-01
platform: macOS 27.4 arm64
scope: `apps/desktop-tauri2/src/startup.rs`, `apps/desktop-tauri2/src/projects.rs`, `apps/desktop-tauri2/src/compiler.rs`, `apps/web/src/projects/host.ts`
commands: `npm run build:web_v1`; `cargo test --manifest-path apps/desktop-tauri2/Cargo.toml --locked --test native_compiler -- --nocapture`; `cargo test --manifest-path apps/desktop-tauri2/Cargo.toml --locked startup::tests -- --nocapture`; `npm run test --workspace=@orbital/web -- --run src/projects/host.test.ts src/projects/edits.test.ts`
tests: PASS
parity: PASS for native JSON module validation/discovery and document handoff contracts
benchmark: NONE
rollback: PASS — no production source changed; revert this evidence commit only
decision: PASS — local M8.01 acceptance
blockers: NONE for the local feature check
next_action: include project handoff in the M8 clean-machine rehearsal

The existing implementation reads imported local JSON into the immutable compiler snapshot, validates JSON through the isolated native compiler, and reports imported paths for later edits. Native compiler tests cover valid JSON, malformed JSON, edit mode, and import discovery. The document handoff tests cover unique session URLs, fragment routing, stale token rejection, and same-origin acknowledgement. Web tests cover the Tauri project-switch request and edit drain contract.

## Packaged macOS arm64 replay

The existing ad hoc product bundle passed `node scripts/tauri2/verify-bundle.mjs <app>` before evidence review. Its host executable had SHA-256 `f1d07cdb12ac7fe60e0fa4574882f9952c5f0bc7005d5fed955491425750977b`. The replay used the current macOS GUI account and disposable drafts.

1. Create draft A, create draft B and reopen A from Recents. Observe a new document session and the expected project on each transition.
2. While A is active, import a local `fixture.json` from B's `index.tsx` and set the stage background to its `#2B6541` value. Open B from Recents and confirm the inspector shows `2B6541`.
3. Return to A and confirm its original `161616` background. The host PID and process start time matched before and after the replay.

## Packaged vector export smoke

In B, set the active scene to 160×96 with fill from the JSON fixture and workarea `[0, 0.5]`. After the external source change, the active draft requested reauthorization. The native Open picker and trust prompt reloaded B in the same host. The bundled `orbital-cli export scene` produced a 3,274-byte MP4 with a 1800×1080 H.264 track at 30 fps and an AAC track. Both durations were 0.500 seconds. `ffprobe` reported 15 video frames, and `ffmpeg` decoded all 15. Both sampled frames yielded RGB `[52, 102, 71]` against authored `[43, 101, 65]`, so the exploratory ±5 channel comparison failed. This smoke establishes the local export path and frame count. The color parity, corpus timing and RSS gates stay open.
