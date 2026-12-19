# M5.01–04 Phase 2 export preparation

## Current export path

The CLI can start the desktop app in the background. On macOS, the Tauri 2 host still builds its Wry `WKWebView` window with visibility and focus disabled for a hidden launch. DAPI `export` runs in the editor renderer and calls `renderScene`, which is also the UI export path. The Tauri DAPI path uses a bounded in-memory transfer. The UI uses positioned writes and a staged file commit. [CLI launcher](../../../../apps/cli/src/cli-client.ts#L110) · [Tauri window](../../../../apps/desktop-tauri2/src/main.rs#L532) · [DAPI render call](../../../../apps/web/src/dapi/handlers/export.ts#L170) · [UI capability harness](README.md).

`renderScene` creates a capture world and passes it to `createEncoder`. On desktop, capture compiles the current project folder and mounts the bundle at the requested frame rate. The fresh world shares the project library and tracks loaded fonts. The encoder sets the work area playhead each frame, resolves assets and playback, applies motion and transforms, and rasterizes to Canvas. Mediabunny submits video and audio and finalizes the output. This runs in a browser-grade context even when the window is hidden. Keep that path for whole-scene fallback. [Render context](../../../../apps/web/src/context/render.ts#L118) · [Capture compile](../../../../apps/web/src/engine/capture.ts#L53) · [Mount](../../../../apps/web/src/engine/capture.ts#L146) · [Encoder loop](../../../../packages/encoder/src/encoder.ts#L263) · [Finalize](../../../../packages/encoder/src/encoder.ts#L336).

## Pilot contract

- Select a single scene with one footage layer filling the output and one axis-aligned solid rectangle drawn above it. Use sRGB compositing and opaque output. The resolved crop is in source pixel coordinates. The rectangle's transform is its integer destination bounds, with RGB fill and explicit opacity. The pilot has no font dependencies.
- Use AVC/AAC MP4 and one pre-resolved 48 kHz stereo PCM audio input that starts at output sample zero. The audio extent is the ceiling of the exact rational job duration in samples. This describes the input to a future encoder. AAC padding and decoded A/V endpoint parity still require runtime measurement.
- Record the job and narrow frame-IR versions, revision SHA-256, two media SHA-256 values, seed, half-open frame range, and rational FPS. Frames arrive in work area order. Each frame records the selected source timestamp in integer microseconds. Output time starts at zero and follows the rational frame index even when the work area starts later.
- A future producer keeps the existing Solid/JSX compiler in the host and resolves the capture world sequentially in TypeScript. It must classify the whole scene, including JS whose effects the IR cannot express. Only independent resolved frames could be parallelized after this step. The current module accepts pre-resolved data at that boundary.
- The preflight copies and freezes the data, checks every frame against the selected pilot, and compares the revision and media hashes to observations supplied by the scoped host. A future executor would need the same verified media bytes, with their lifetime pinned so path replacement cannot race preflight. No filenames, destination handles, callbacks, source code or credentials cross this boundary. Unsupported scene features select Canvas/Mediabunny for the whole scene. Stale, malformed and unknown-version inputs yield no job. The preflight takes no writer and performs no output I/O. [Internal implementation](../../../../packages/encoder/src/export-job.ts).

## Local verification at `beb7a2d`

The synthetic fixture uses seed `42`, 1280×720, `30000/1001` fps, frames `[12, 14)`, and 3,204 PCM samples per channel. Its revision and asset digests are synthetic identifiers. The expected result is pilot eligibility for the resolved fixture and whole-scene fallback for HTML, Three.js, custom shaders, arbitrary composition, unresolved animation or text. It produces no media and does not verify codec or renderer capability. [Fixture](../../../../packages/encoder/src/export-job.test.mjs).

| Command | Result |
| --- | --- |
| `node --test packages/encoder/src/export-job.test.mjs packages/encoder/src/audio-worklet.test.mjs` | Six tests passed on Node 26.15.0, including four preflight tests. |
| `npm run check --workspace=@diffusionstudio/encoder -- --incremental false` | Passed. The first check reported `unknown` footage properties inside the frame callback. Capturing the checked scalar bounds fixed the narrowing on the second run. |
| `git diff --check` | Passed. |

## Manager workspace verification

| Command | Result |
| --- | --- |
| `npm run check` | Exit 0. |
| `npm test` | Exit 0. |
| `npm run lint` | Exit 1. |
| `npm run lint --workspace=@diffusionstudio/web -- --quiet` | The parser project does not include `public/auth/tauri-callback.js`. `no-control-regex` reports errors at `src/engine/asset-actions.ts:107` and `src/projects/fs.ts:52`. All three diagnostics are unchanged from `HEAD`. |

**HOLD.** The lint failure leaves Runbook §5 unmet. This checkpoint made no Rust changes and has no native executor, desktop replay, codec result, or timing sample. The Tauri 2 and archived Electron baseline gates still apply. [Tauri baseline](README.md) · [Electron archive](../m500/README.md).
