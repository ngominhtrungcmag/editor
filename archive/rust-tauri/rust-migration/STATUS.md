# Orbital Oxide — local acceptance

Codex · feat/rust-foundation · baseline 70204ee674e6110e811f9e8369691f08cd60a622 (main = origin/main, only origin). Candidate working diff, no commit. macOS arm64. No rollout.

> Note: Raw historical M0–M6/M8 benchmark and evidence artifacts were pruned from the working tree (recoverable from Git history), while Tauri 2 evidence (`evidence/m500-tauri/`, `evidence/p2dec*`, `evidence/s19-bun.md`) is retained.

| ID | Status | Evidence | Blocker | Next action |
| --- | --- | --- | --- | --- |
| M0.01 | PASS | README, npm workspaces, release/Windows CI, BYOK security, architecture and upstream sync inspected. 35 files changed from f510beb2 including BYOK and agent settings. Existing untracked .local-plans/ and locks/ preserved. | — | Run baseline |
| M0.02 | PASS | Existing dependencies, npm run check, lint, test, build, build:desktop all exit 0. Vite chunk and Swift Sendable warnings. | — | Generate fixtures |
| M0.03 | PASS | scripts/benchmarks/manifest.json, deterministic 16/128/1000 TSX rects + generated SVG. | — | Trace replay |
| M0.04 | PASS | Correlated spans in Electron replay only. Real compiler, mount, Koota, layout, image encoder, MCP in-memory listTools. | — | Measure release |
| M0.05 | PASS | replay.json, 35 cycles on M5 Pro. BENCHMARKS.md records environment and limitations. | — | Rank spans |
| M0.06 | PASS | Reconcile, compile, write. Provider excluded. M0 gate PASS. | No production math hotspot | M1 opt-in infrastructure only |
| M1.01 | PASS | cargo tree --offline, rustup 1.99.0, bindgen 0.2.117, locked workspace. | — | See acceptance below |
| M1.02 | PASS | All 20 exported functions ported, cargo check --workspace --locked. | — | See acceptance below |
| M1.03 | PASS | cargo test, TS tagged fixture generator seed 1729 and deterministic inverse test. | — | See acceptance below |
| M1.04 | PASS | Native differential 1011/1011 after matching JS hypot normalization at skew -90°. | — | See acceptance below |
| M1.05 | PASS | cargo test edge_contract locks division by zero, vertex containment and touching bounds. | — | See acceptance below |
| M1.06 | PASS | Release Wasm validated. Batch F64 9→6 and 8→4 passed differential checks. | — | See acceptance below |
| M1.07 | PASS | Node active, disabled, unsupported, missing, corrupt, ABI, shape, panic/trap, invalid layout PASS. No retry. | — | See acceptance below |
| M1.08 | PASS | Clean npm ci stable build and Wasm rebuild, Chrome Vite module and production, packaged offline renderer smoke passed. | — | See acceptance below |
| M1.09 | PASS | math.json and startup.json. Compose full adapter slower at every size. No ECS change. | — | See acceptance below |
| M1.10 | PASS | Local fmt, clippy all features, Rust tests, release parity, smoke PASS. rust-pilot.yml added. Hosted CI NOT RUN. | — | See acceptance below |
| M1.5.01 | PASS | Original 35-cycle replay and all M0 PNG hashes match. [Expanded raw](m15-baseline.json) records 77 full cycles and 77 changed-source same-world reloads across six fixtures at 70204ee6. | — | Profile mount and run controlled experiment |
| M1.5.02 | PASS | [Raw profile](m15-profile.json) and [flame graph](m15-mount-flame.svg) identify redundant index writes triggering synchronous cache rebuilds. Skipping only equal writes reduced flat 1,000 median mount from 11,659.6 to 80.7 ms, with exact tree, timeline and PNG parity in the 18 pairs. | — | Add regression test for authoring semantics before a production fix |
| M1.5.03 | PASS | [Reconciler regression](../../packages/reconciler/src/document.test.ts). RED on unchanged source: 3 index notifications for two appends, expected 2. GREEN with the targeted guard: 2/2 tests, including initial write, observer order, anchored moves, reparenting, removal, stale index repair, cache order and disposal. Reconciler TypeScript and diff checks pass. | — | Verify editor parity, cleanup and rollback |
| M1.5.04 | PASS | Frame-12 stage insertion failed before the guard and passes with all five reconciler tests and the package type check. The [verified Electron rerun](m15-lifecycle.json) for `0287cdb` matches all twelve dynamic PNGs and passes editor parity, rollback, failed mount and 50 lifecycle cycles per arm. All five workspace commands passed, including 525 tests. | — | Release gate passed below |
| M1.5.05 | PASS | Candidate `0287cdb` matched all 35 default M0 hashes, all 288 alternating cycle hashes and all 77 changed-source reload hashes. Flat 1,000 median mount fell from 10037.80 to 65.40 ms and median full cycle from 10351.20 to 351.38 ms. Respective p95s fell from 10266.30 to 71.60 ms and 10569.42 to 374.66 ms. Flat 16 full-cycle median rose 0.18 ms while p95 fell. Both scaling probes passed. [Release gate](BENCHMARKS.md#m1505-release-gate). | — | — |

## EP02 Round 4 status

**HOLD** for existing migration gates. Round 4 results are pending. The offline Electron profile will measure the current TypeScript path on copies and rank retention, disposal, decode and copy costs for R5/R6. Promotion and rollback still follow the existing milestone gates. [Protocol](BENCHMARKS.md#ep02-round-4-protocol) · [Rollback](ROLLBACK.md).

## Acceptance

M1.5.03 red and green command: `node_modules/.bin/vitest run --no-cache packages/reconciler/src/document.test.ts`. RED exit 1 (`[(first, 0), (first, 0), (second, 1)]` instead of `[(first, 0), (second, 1)]`). GREEN exit 0. `npm run check -w @diffusionstudio/reconciler && git diff --check -- packages/reconciler` exited 0.

M1.5.04 used the same regression command. RED exit 1 with the late property write throwing the Koota `addTrait` TypeError. GREEN exit 0 with all three tests passing. The reconciler type check and parity bundle and Electron runs exited 0. [Capture and workspace verification](BENCHMARKS.md#m1504-capture-after-scene-disposal).

The M1.5.04 structural retry reproduced the frame-12 stack overflow, then passed all four reconciler tests and the package type check. [Structural capture verification](BENCHMARKS.md#m1504-structural-updates-after-scene-disposal).

For `0287cdb`, root `npm test` passed all 525 tests, including five reconciler regressions through the registered workspace script. The same candidate passed `npm run check`, `npm run lint`, `npm run build` and `npm run build:desktop`. [Stage insertion verification](BENCHMARKS.md#m1504-stage-insertion-beside-a-discarded-scene).

M0 PASS. M1 PASS for infrastructure only on macOS arm64. The M1 editor consumer runs synthetic batches at opt-in startup. M1.5 PASS for `0287cdb`. The release verifier matched the lifecycle provenance and exited 0 with `targetPass: true`. [Measurements](BENCHMARKS.md) · [Compatibility](COMPATIBILITY.md) · [Rollback](ROLLBACK.md) · [Contract](MODULE-MAP.md).

The earlier workspace test run hit `EADDRINUSE` on port 3274 in the MCP test. Its rerun passed 520 tests before reconciler test registration.

Final independent review APPROVED `0287cdb` after verifying release-gate provenance, all twelve archived PNGs against their reference captures, and the workspace log recording 525 passing tests. [Lifecycle evidence](m15-lifecycle.json) · [Release gate](BENCHMARKS.md#m1505-release-gate).

## M2 local acceptance

**Overall HOLD.** Both candidate release comparisons passed exact parity. The final pooled mixed-1000 comparison met the hotspot, workflow and p95 targets. The ten baseline-first pairs showed a smaller workflow gain, and both extended lifecycle arms exceeded the supplemental 512 KiB early retained-heap limit. Keep M2 in TypeScript and defer promotion. [Results](m2-results.md) · [Reproduction](m2-reproduce.md).

| ID | Status | Evidence and disposition |
| --- | --- | --- |
| M2.01 | PASS for oracle, Rust HOLD | Frozen 17-scenario baseline, profile and smoke A/A. Tests compare data-only ordered hierarchy observations with ECS matrices, visibility and placement. Full Rust adapter benefit remains unproven. |
| M2.02 | TS candidate HOLD, Rust NO-GO | Final pointer optimization passed exact parity and reduced pooled timeline median from 712.20 to 230.25 ms. Order-sensitive workflow and failed lifecycle block promotion. |
| M2.03 | Keep TS, Rust HOLD | Fractional keyframes, exact endpoints, preset timing and custom tickers verified. The measured profile does not support porting the current motion path. |
| M2.04 | Keep TS, Rust HOLD | PCM and edge fixtures passed. Waveform and silence spans include decode. A full-adapter gain is unproven. |
| M2.05 | HOLD | Exact release parity, Chrome/Electron rollback and isolated M1.5 pass. Both extended heap checks fail. Their comparable late plateaus do not resolve the early threshold failures. |


Allocation snapshot erratum. The mounted workflow probe snapshot is taken before project open and mount, so its reported 11.3 MB delta includes mount and workflow work. The probe cannot isolate workflow allocations. The PLAN and user timing gates apply to the pooled samples.

## M3 and M4 local acceptance

Both pilots ran against `c04e380`. **M3 and M4 promotion remain HOLD.** The existing production media and Canvas paths remain active.

| ID | Local result | Remaining gates |
| --- | --- | --- |
| M3.01–04 | Framed worker and bounded PCM16 probe, slice, peaks and silence passed their pilot checks. Fake-worker tests cover crash, cancellation, deadlines and stale project/revision replies. The backend spike exercised generated WAV only. | Keep time ranges in TypeScript after the 48 versus 51 peak discrepancy. Validate broader codecs and metadata, thumbnail/seek behavior, streaming, cache invalidation and representative end-to-end gain. |
| M3.05–07 | DAPI oracle and regression checks passed locally. | Preserve asset identity and cache contracts, validate DAPI/CLI integration and path policy, and complete package smoke, signing and license review. |
| M4.01–03 | SceneIR v1 and the offscreen subset passed local macOS arm64 goldens. The sheared ellipse rejects to full Canvas, and real device loss triggers Canvas fallback. | Extend capability and golden coverage, including text, media, masks, effects and custom surfaces. |
| M4.04–08 | GPU readback was slower on the three small fixtures. | Prove preview/export parity, resource budgets and recovery, and measure larger scenes and other platforms. |

Recorded checks include Rust workspace formatting, locked Clippy and tests, release pilot harnesses, 52 DAPI tests and 1,011 M1 native and WASM parity inputs per backend. [M3 checks](m3-pilot.md) · [M4 checks](m4-pilot.md) · [Timing archive](BENCHMARKS.md#m3-and-m4-pilot-measurements).

## December 13 local integration status

The source freeze is `c04e380` plus the frozen working changes and pilot sources. The results below apply to local harnesses. M2.05, M3 and M4 promotion remain **HOLD**. [Raw evidence and commands](evidence/oxide-20261213/README.md).

| Task | Status | Evidence and next action |
| --- | --- | --- |
| M2.05 retention | HOLD | Both current-freeze arms match exact workflow parity and fail the 512 KiB gate. All 94 snapshot digests were verified. Candidate cycle 200 still shows sparse-set backing arrays reachable via the `queries` Set after world destruction. A controlled owner-release experiment is needed to determine whether this is a leak. Historical replay remains blocked by dependency and main-bundle mismatches. |
| M3.02–03 codec probe | Spike complete, backend HOLD | FFprobe matched the DAPI oracle for one of 13 valid inputs. Packet, timestamp, track and tag differences and GPL-enabled local FFmpeg keep backend selection and distribution on HOLD. Resolve each required field and verify seek and thumbnail parity before selecting a backend. |
| M3.04 PCM streaming | Parity PASS, promotion HOLD | Bounded PCM16LE streaming matches the TypeScript seconds-range oracle, including the 51-peak case, and covers cancellation, deadline, corrupt input and stale results. The short path regressed. Measure worker and host peak memory and define the operation and workload envelope before considering opt-in. |
| M3.05–07 desktop adapter | Fixture harness PASS, integration HOLD | Startup regression fixed. Seven targeted tests and an actual desktop run passed. Native WAV probe was slower locally, while grab, filmstrip, waveform and thumbnail used TypeScript. Validate production asset identity and queue/path policy, cross-platform packages, provenance, signing and CLI/MCP parity before wiring. |
| M4.04 paint and text | Local goldens PASS, extension HOLD | Five paint goldens and the isolated 1×1 alpha-64 regression passed. Canvas-shaped multilingual text retains its local golden pass. Broader compositing, video, effects and font coverage remain open. |
| M4.05–08 preview and capture | Local lifecycle PASS, promotion HOLD | Four workloads ran on WebGPU, with 2,160 sustained GPU frames and 16 exact parity captures. Eighteen workloads used whole-scene Canvas. Device-loss regression checks passed. All four missed the adapter and workflow gates, and only one met the p95 gate. |

[Measurements](BENCHMARKS.md#december-13-local-integration-measurements) · [Compatibility](COMPATIBILITY.md#december-13-pilot-compatibility) · [Rollback](ROLLBACK.md#december-13-pilot-rollback).

## December 13 local gate follow-up status

| Task | Local result | Promotion |
| --- | --- | --- |
| M2.05 retention | Fixed-pointer before/after parity matches all 82 paired run digests. At 35 cycles, first-block medians fall from 1,131,496 to 717,036 bytes for baseline pointer and from 1,127,814 to 712,512 bytes for candidate pointer. Both fail 512 KiB in every length bucket. Profile the remaining first-block retainers against the patched dependency with the same harness and rerun the existing gate. | HOLD |
| M3 bounded WAV baseline | Local PCM16LE probe and analysis pass the bounded comparison. Warm operation gains are 24.1% and 87.4%. Full workflow and packaging remain unproven. | HOLD |
| M3.02–03 codec probe | Exact DAPI values on 17/17 valid smoke fixtures and 13/13 timed fixtures, with two matched malformed outcomes in each run. Timed probes miss the latency gates and have no valid child RSS. | HOLD |
| M3.04 PCM streaming | Exact short and 15-minute waveform/silence range parity. Short latency regressed and long latency improved 98.3%. End-to-end workflow and peak host/worker RSS remain unproven. | HOLD |
| M3.05–07 Electron adapter | Fixture probe hashes match on both sizes. The short median gains 2.9% and the long median regresses 141.6%. The other tested operations use TypeScript. | HOLD |
| M4.04 paint | Five local goldens pass with zero missing interior or edge pixels. Whole-scene fallback and the isolated alpha-64 loss regression pass. Wider compositing and end-to-end benefit remain open. | HOLD |
| M4.04 text | The corrected hardware run passes exact short and long Canvas atlas captures and device-loss fallback. Atlas timings regress and platform font coverage remains open. | HOLD |
| M4.05–08 preview and capture | Four workloads verify actual WebGPU, 16 exact parity captures and 2,160 sustained GPU frames. All four miss adapter and workflow thresholds. Only one passes both p95 bounds. The remaining 18 workloads use whole-scene Canvas. | HOLD |

The root workspace test run passed 543 tests. These are independent local harness results. The existing TypeScript, Mediabunny and Canvas paths own production execution. [Run evidence and exit statuses](evidence/oxide-gates-20261213/README.md).

### M2.05 residual retention follow-up

**HOLD** for residual retention and historical pointer promotion. The manager smoke run completed with `SMOKE_PASS` and the full replication completed all 82 runs at `c04e3806d82163461129bb76059016d69296dbc0`. All 82 keyed digests, edit histories and fixture hashes match the archived patched run. All 58 unprofiled early heap samples exceed 524,288 bytes. The current release baseline still rejects the preexisting `transcode.ts` input delta, and the historical release comparison rejects the HEAD mismatch. Residual ownership and release replay remain unresolved. [Commands and evidence](evidence/m205-next/README.md).

### M2.06 renderer cache budget

**HOLD.** Electron terminated with SIGABRT in both the preflight and bundled baseline launch. The baseline probe builds and is available for the Electron host. The aggregate cache change is pending the renderer baseline. [Commands and evidence](evidence/m206/README.md).

### M2.06 candidate checkpoint

The manager collected the renderer baseline. The candidate now has one budget for reusable renderer atlases, shader surfaces and masked-effect layers, with an uncached path for draws that exceed the budget. The default remains the disabled policy. **HOLD** pending manager verification of RGBA, pressure, rollback and RSS on the Electron host. [Candidate command and local checks](evidence/m206/README.md#candidate-handoff).

### M2.06 final gate

**HOLD** after two rounds. The first round failed in the LRU fixture, which attempted bitmap transfer before creating a canvas context. After the fixture correction, all three policies achieved exact fixture and RGBA parity at 12 and 96 cycles. The 96-cycle run peaked at 660656 KiB process-tree RSS for disabled, 1404096 KiB for bounded and 1780944 KiB for oversized fallback. Post-disposal RSS also rose across cycle blocks. The experiment and its tests were rolled back. The patch preserves the harness for replay. [Raw results and commands](evidence/m206/README.md#final-gate-and-rollback).
### M3.04-prod bounded desktop waveform

Historical checkpoint. **HOLD** pending controlled Electron trials at the time. The explicit dev launch opt-in enabled bounded File byte IPC for canonical PCM16LE WAV of at least 60 seconds. The legacy descriptor fixtures and the new byte protocol peak oracle passed. The candidate was handed off for manager verification and later rolled back at the final gate. [Commands, limits and rollback patch](evidence/m304-prod/README.md).


### M3.04-prod final gate

**HOLD** after two controlled Electron rounds at dirty baseline HEAD `c04e3806d82163461129bb76059016d69296dbc0`. Round 1 regressed 15-minute time and RSS and stopped at missing worker RSS on the 60-second cold pair. Round 2 completed with exact parity and worker RSS captured. The 15-minute workflow median fell from 482.65 to 290.40 ms while peak sampled process-tree RSS rose from 574,128 to 628,496 KiB, exceeding the TS ceiling. The candidate and its tests were rolled back, restoring the original TypeScript path. [Raw reports, patches and replay](evidence/m304-prod/README.md).

### M5.00 — HOLD pending Electron evidence

Six-case Canvas/Mediabunny harness implemented. Offline self-test and bundle/media preflight passed. The manager runs Electron and workspace verification before promotion. See [M5.00 evidence](evidence/m500/README.md).

### M5.00 — Round 1 gate

Historical checkpoint. **HOLD** after round 1. Four cases completed round 1. Overlay occlusion invalidated the destination probe in the two footage composites, and all three AAC scenes exceeded the one-frame packet timing gate. The revised harness moved the overlay in an attempt to clear the probe and collected decoded AAC evidence after a packet timing failure. The overlay still occluded the probe in the final run. [Round 1 and replay](evidence/m500/README.md#round-1-and-final-rerun).

### M5.00 — Final gate

**HOLD** after two Electron rounds. Four cases completed in each round. Overlay AAC and WhyGrain proxy failed both cold samples. The overlay still occluded the footage destination probe, and all three AAC scenes ended 69.333 ms late in packet and decoded output against a 33.333 ms gate. The live harness was removed after archive replay checks. M5.04a requires a valid M5.00 baseline per the [proposal](m5-fframes-skia-proposal.md#L12). M5.07a requires a native exporter for its supported scenes. M8 requires stable native M3 and M5. [Raw reports and replay](evidence/m500/README.md#final-gate).

### M5.00 — Archive follow-up

Full offline replay from the recorded HEAD restored the exact tracked input diff, matched all nine manifest file hashes in each round and passed both self-tests. M5.00 remains on **HOLD**. M6.01 deterministic agent-loop profiling is the next independent task. [Replay instructions](evidence/m500/README.md#archive-replay).

### M5.00 Phase 2 — Tauri 2 preflight HOLD

**HOLD** at `beb7a2d`. Both system checks hit `EPERM` on the loopback listener needed by the Tauri 2 production export driver, triggering Runbook §6.4. Actual codec, media and HTML fallback capability remain unverified. M5.04a remains gated on a valid baseline and a measured hotspot. M5.07a requires a passing native exporter. [Tauri preflight evidence](evidence/m500-tauri/README.md).

The manager's two loopback checks passed at the same SHA. The synthetic UI capability harness and its offline oracle self-test are ready. The managed worker has no authorized isolated GUI launch path. Production capability and baseline timing remain pending desktop replay. [Replay commands and evidence](evidence/m500-tauri/README.md#resume-after-the-manager-socket-controls).

**2026-12-17 HOLD.** The manager's checkout was dirty at `beb7a2d`. The account's Darwin user temp directory already contained `orbital`, and the hosts share a Keychain service. The production GUI remained untested. No baseline was collected and no native export spike was started. [Capability evidence](evidence/m500-tauri/README.md#2026-12-17-hold).

**2026-12-18 verification.** The oracle self-test passed in a fresh `TMPDIR` with `/opt/homebrew/bin/python3.12` (`self-test-bundle-identity-rejected`, `self-test-mov-rejected`, and `self-test-passed` for both synthetic arms). `npm run check`, `npm test` (808 passed, 1 skipped), and `npm run build:desktop` all exited 0. The build emitted only existing Vite chunk-size and dynamic-import warnings. This does not establish production WKWebView export capability, codec parity, timing, RSS, or bundle provenance because the isolated GUI session and stock-bundle replay were unavailable. The Phase 2 baseline remains **HOLD/BLOCKED** on the clean macOS GUI account and shared temp/Keychain isolation described in the runbook.

The current checkout was rebuilt with `npm run make:tauri2`; the resulting bundle passed the local ad hoc signature preflight and carries `CFBundleIdentifier=studio.orbital.editor`. A real harness launch reached the packaged dashboard, then stopped before export because the account already had Orbital launch state. A subsequent attempt was rejected immediately by the harness's clean-account guard. No production output was accepted as evidence, and no existing user launch state or Keychain data was removed.

### M5.01–04 Phase 2 — Local preparation checkpoint

**HOLD.** The manager ran `npm run check` and `npm test` (both exit 0) and `npm run lint` (exit 1). Six encoder tests also passed independently. The isolated web lint reproduced three diagnostics unchanged from `HEAD`. The preflight exercises whole-scene fallback selection in isolation. Desktop export still uses the browser-grade path. M5.04a and M5.07a remain gated on their existing prerequisites. [Verification and limits](evidence/m500-tauri/prep.md).

### M6.01–03 edit loop

**HOLD.** The Node replay verified exact TSX and completed the production write and both disk compiles on flat 512- and 1000-node fixtures. The harness bundles build locally. The manager Electron smoke and paired performance gate remain pending. [Replay commands and raw evidence](evidence/m601/README.md).

The first Electron smoke sampled the stage background outside the default preview camera's scene. The revised harness uses an identity camera and samples an edited foreground rectangle. A local stamp candidate is available for the corrected smoke and paired trial. [Candidate and raw profiles](evidence/m601/README.md#foreground-probe-and-stamp-candidate).

Historical checkpoint. Round one passed parity and reduced median wall time by 6.3% at 512 nodes and 8.9% at 1000 nodes. The round-two candidate skipped parsing exact-text cache hits in the stamp pass. It was rolled back after the paired trial missed the performance gate. [Round-one spans and final candidate scope](evidence/m601/README.md#round-two-candidate).

### M6.01–03 final gate

**HOLD** after two Electron trials at `c04e3806d82163461129bb76059016d69296dbc0`. TSX and decoded pixels matched in both rounds. Median wall changed by −6.3% and −8.9% at 512 and 1000 nodes in round one, and by −7.6% and +0.7% in round two. Both rounds missed the 20% improvement gate. The experimental code, tests and live harness were rolled back. The manager reported 22 focused desktop tests and `npm test` passing. The independent task queue is exhausted. M8 remains blocked on stable M3 and M5. [Archived trials and replay](evidence/m601/README.md#final-gate-and-replay).

### P2 December local macOS

The refreshed post-review matrix passed TypeScript, Vite, 194 locked Cargo tests, release check, 34 Node tests, 25 Bun tests, 318 web tests, 68 agent-chat tests and the packaged smoke build. Two Cargo tests were ignored and two Node tests skipped. The isolated packaged smoke passed create, edit, reopen, audio import, export pixel checks and clean shutdown. Both isolated release fixtures passed preflight, three warmup pairs and ten measured pairs for draft creation, edit, save and reload. The synthetic Electron arm used outer Seatbelt with its Chromium sandbox disabled and a private fixture singleton marker. Live rollout gates remain open. [Acceptance matrix and isolated fixtures](evidence/p2dec-verification.md)

### S19 macOS 14 packaging

S19 is **CLOSED** for local arm64 packaging. On arm64 macOS 27.4, standard make and smoke bundles built offline using cached Bun 1.4.5 and passed ad hoc preflight. Both plists declare macOS 14.0. The Rust host and Swift helper target 14.0, and the agent host and CLI target 13.0. With the Bun cache ancestry, startup data volume and colon checks in place, all 19 steps passed in one offline run, including the isolated packaged GUI smoke. The matrix passed 650 tests, including 45 Node tests, with two Cargo tests ignored and two Node tests skipped. Each standard bundle's executable SHA-256 values matched its earlier offline build. [S19 evidence and commands](evidence/s19-bun.md)

### Deferred pre-distribution checklist

- [ ] Verify runtime on macOS 14.
- [ ] Build the Intel package and verify runtime on Intel.
- [ ] Sign the app and nested executables with Developer ID.
- [ ] Notarize and staple the distribution artifact.
- [ ] Verify Gatekeeper acceptance on a clean machine.
- [ ] Validate delivery through a test channel and rehearse rollback.

For the full list of environment-, hardware-, and credential-gated tasks open for community continuation (including macOS GUI isolation, Linux/Windows BYOK transport, live provider smoke tests, and hosted CI), see [COMMUNITY-HANDOFF.md](../COMMUNITY-HANDOFF.md).

## Track C0–C3 — 2026-12-18 local closeout

**C0 — HOLD for ancestry reconciliation.** `feat/rust-foundation` at `906a71f9` does not contain A5 `94770601`, version pin `5508707d`, or B3 `574c7e9d` as ancestors, although those commits remain available on their dedicated branches and the B1–B3 integration line. The checkout is intentionally dirty and was not reset or cherry-picked. The `bowhead` `bridge.rs` patch is preserved for C1 review. [Raw evidence](evidence/c0-c3-20261218/README.md).

**C1 — HOLD.** Existing two-round WKWebView/bootstrap evidence remains the source of truth. Product-bundle Save As and real WKWebView export were not accepted, and no blind GUI rerun was performed. `projects:delete` remains Recent-only by existing contract. The 4 MiB DAPI payload limit remains an explicit boundary.

**C2 — HOLD.** No new M8.02 pair is accepted from the dirty checkout. Existing S19/P2 measurements remain local historical evidence. The npm cache currently contains `nanoid-6.0.1.tgz`, so the prior offline `ENOTCACHED` failure needs a clean isolated reproduction before any fix is claimed.

**C3 — HOLD.** Workflow audit found Electron still invoked by `rust-pilot.yml` and Electron package targets in release workflows. Source-level scan found no tracked FFmpeg/GPL reference, but no generated-bundle SBOM was produced. Hosted CI, signing, notarization and OAuth remain gated and untouched.

See [Track C evidence](evidence/c0-c3-20261218/README.md).

## M8.01–M8.06 verification

**M8.01 — PASS on macOS arm64.** An ad hoc product bundle switched A→B→A within the same process. The renderer applied a local JSON import, and focused web, startup and native compiler tests passed. [Evidence](evidence/m801/README.md).

**M8.02 — HOLD.** The opt-in harness records unique bundle bytes, launch-to-visible-window time, idle process-tree RSS and optional edit/reload peak RSS. Unit tests passed. A one-pair launch probe is available and Node 24 emitted an Electron Forge bundle. A matched stock-bundle edit/reload run and complete WebKit process attribution remain pending. [Evidence](evidence/m802/README.md).

**M8.03 — PASS on macOS arm64.** Node ESM and pinned compiled Bun both resolved the SDK CLI, exercised a stub child, spawned a local command and passed the Unix WebSocket round-trip. The protocol and Rust lifecycle suites passed. [Evidence](evidence/m803/README.md).

**M8.04 — HOLD.** The existing lazy Agent Chat sidecar passed the local fake-harness contract for authorization, streaming, reconnect, cancellation and shutdown. Live provider and packaged clean-account GUI replay remain unverified. [Evidence](evidence/m804/README.md).

**M8.05 — HOLD.** The existing DAPI/MCP/CLI bridge passed focused synthetic transfer, reverse-call, cancellation, error and CLI settings tests. The packaged CLI returned the active project through real WKWebView on both sides of a live switch. Concurrent packaged multi-project isolation remains unverified. [Evidence](evidence/m805/README.md).

**M8.06 — HOLD.** Rust Keychain and private BYOK RPC contract tests passed for validation, provider allow-list, versioning, masked summaries and recovery policy. The integrated Bun vault and recovery fixtures passed 9/9. Real Keychain GUI smoke remains unverified. [Evidence](evidence/m806/README.md).

### M5.00 product-bundle vector smoke, December 19

The arm64 product bundle exported a half-second vector scene through the packaged CLI and real WKWebView. The MP4 contains 15 H.264 frames at 30 fps and an AAC track. Both streams report 0.500 seconds. First and last decoded samples match each other, with a nine-level maximum difference from the authored RGB. M5.00 still requires the matched corpus baseline, including media, timing and RSS. [Fixture and results](evidence/m801/README.md#packaged-vector-export-smoke).

### W5 protocol and W6 PCM replay, December 19

**W5 — PASS locally.** The Rust workspace and all nine worker protocol and WAV oracle tests passed. **W6 — HOLD.** The 15-minute fixture matched the TypeScript oracle and was faster at the operation boundary. Short requests remained slower and the replay did not measure production IPC or process-tree RSS. [Commands and raw paired timing](evidence/w5-w6-20261219/README.md).

### Standalone macOS arm64 build and local acceptance

**PASS for the local standalone build, native Save As and packaged smoke.** The relocated ad hoc product bundle booted in Guest mode, served MCP, persisted an edited project through native Save As and reopen, and exited cleanly. The isolated fixture passed WAV import, capture, MP4 video and audio, and shutdown. This milestone does not close the stock corpus or performance gates. Intel/macOS 14 runtime, OAuth production and distribution were out of scope. [Build and test evidence](evidence/local-arm64-20261219/README.md).

### M4 Rust renderer bridge

**PASS for the local Rust renderer bridge.** `orbital-render` now has a normal `@orbital/rust-bridge/renderer` entry point, a version-pinned WASM build script, ABI and fail-closed diagnostics, and two bridge tests. The bridge owns scene validation and tessellation while the WebGPU host owns command submission. The production Canvas render system remains the fallback until broader scene capability, performance and device-loss gates pass.
