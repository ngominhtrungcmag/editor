# Orbital Oxide — local acceptance

Codex · feat/rust-foundation · baseline 70204ee674e6110e811f9e8369691f08cd60a622 (main = origin/main, only origin). Candidate working diff, no commit. macOS arm64. No rollout.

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

### A4 local arm64 acceptance — 2026-12-18

A4 is a local verification branch only. Verified ancestry is `ccc7472b` including `49b9296e` and `906a71f9`, then local A2 tip `f873f7be` → `c6df61d8` and A3 tip `768907e7`; the resulting merge tips are `85bf3dbd` and `f824b4a6` with both parent lines retained. `ENABLED=false` remains unchanged.

| Gate | Local result | Scope decision |
| --- | --- | --- |
| Disposable preflight | Offline `npm ci --offline` failed `ENOTCACHED` for `nanoid-6.0.1.tgz` after one attempt. Online locked `npm ci` and `postinstall` then passed. Pinned Bun 1.4.5 arm64 resolved and ran offline. | HOLD for offline reproducibility. |
| TypeScript and web | `npm run check` passed. `npm run lint` passed with four pre-existing warnings. `npm test` passed 807 tests with one skipped. Web `tsc -b` and real Tauri Vite build passed. | Local PASS only. |
| Rust | Cargo fmt check, `cargo clippy --all-targets -- -D warnings`, and locked Cargo tests passed. Cargo ran 180 + 25 + 2 tests, with two ignored second-volume tests. | Local PASS only. |
| Integrated Tauri suites | Node passed 51 with two skips. Pinned Bun passed 25. Migration cases ran in the integrated Cargo and Bun suites using disposable fixtures and mock-only providers. | Local PASS only. |
| Packaging | Standard `make` and explicit `make --cutover` built arm64 bundles and passed local ad hoc preflight. Standard bundle is 209M, cutover is 209M, both report version `0.1.0`. | No release PASS. Signing, notarization and Gatekeeper remain BLOCKED. |
| Fallback and parity | Electron desktop build passed. No GUI Save As retry was attempted. | Save As and stock GUI distribution checks remain BLOCKED. |

Measured command wall times were `npm ci` 47s online after the offline miss, Vite 5.17s, Cargo tests 29.5s, Node Tauri tests 6.0s, Bun Tauri tests 6.4s, standard make 86s and cutover make 109s. No process-tree RSS or p95 measurement was collected in this run.

Distribution remains BLOCKED for Save As, projects:delete Recent-only behavior, stock GUI, OAuth and checkout, signing/notary/Gatekeeper, macOS 14 runtime, hosted CI, and Intel, Windows and Linux. The Tauri/Rust bundle contract is `0.1.0`; the historical Electron and npm package line remains `0.216.1-beta.1` and is intentionally separate. Real profiles, Keychain, BYOK vaults, paid APIs, live OAuth or Checkout, GPL/nonfree codecs, `.tsx` or MCP schema changes were not exercised. Electron fallback remains available. No unsafe gate is promoted.

## A5 Electron removal slice — HOLD

Base SHA `2dbe95cde9c368b6d1ee235af08fbd10063e1a91`. Removed the `apps/desktop` workspace, preload/native Electron helpers, Forge configuration and dependencies, root/workspace Electron scripts, and Electron-only CI packaging references. Tauri 2 remains the active desktop path. MCP migration and rollback code, SolidJS/Koota/TSX, WASM M1/M2 freeze, WebGPU M4, Bun/Node sidecars, Keychain/profile/BYOK, and OAuth/Checkout disabled state were retained.

This is a local A5 slice and is **HOLD** until the required npm, Cargo, Node/Bun, packaging and bundle gates complete twice where applicable. No release PASS is claimed. Electron fallback rollback remains possible by reverting the A5 commit or checking out the base SHA. Save As, distribution signing/notarization/Gatekeeper, hosted CI, Intel/Windows/Linux, real profiles, paid APIs, live OAuth/Checkout, GPL/nonfree codecs, p95 and peak RSS remain unverified or blocked.

## B1 local CLI acceptance

The baseline is `a05ea745c1f3c09fe17962914ed8774f640439f8`. The candidate includes the approved one-file legacy fixture restoration as `0a7aa437f65e4e9ed7536e2a277c191142bd896a`, blob `d0c3d33c1b7433891a4a4587f94e66baf3e55fbc`. All results are local to the isolated macOS arm64 worktree.

| Gate | Result |
| --- | --- |
| Dependencies and web | `npm ci` applied Koota 0.6.6. `npm run check`, `npm run lint` and `npm test` each exited zero. Lint reported four existing warnings. The workspace tests passed 568 with one skip. Standard and cutover used the real production Vite renderer before host Cargo. |
| Packaged CLI parity | The first controlled comparison found differences in help output and argument errors. The second matched stdout, stderr, exit status and mock tool calls across the command matrix, including `ctx`, `m`/`media`, and the `orbital`, `diffusion`, `dapi` and `orbital-smoke` names. It exercised the stdio TCP route and BYOK denial. A separate Rust Unix-socket test verified private stdio SSE delivery and revalidation before the next request. |
| Rust | Formatting, locked Clippy with warnings denied, and locked tests passed for the CLI and host. The CLI passed two tests. The host passed 207 with two ignored. |
| Tauri scripts | `node --test scripts/tauri2/*.test.mjs` passed 52 with two skips, including DAPI and the CLI comparison. `bun test scripts/tauri2/*.test.ts` passed 25. |
| Local packaging | Standard make, cutover make and the packaged smoke build passed ad hoc bundle verification with app plist version 0.1.0 and macOS 14.0 deployment targets. |

The installed FFmpeg was built with GPL enabled. The separate GUI media smoke runner was left unexercised. The smoke bundle and mocked CLI tests are covered above. Local evidence and measurements are recorded in [BENCHMARKS.md](BENCHMARKS.md#b1-packaged-cli-startup).

### B1 private MCP follow-up

The first independent private comparison at `9f914fb6` found that Rust added a negotiated version header to raw stdio and omitted the direct client's optional SSE GET. The final synthetic Unix comparison passed all 24 case pairs across standard, cutover and smoke. It matched relevant HTTP headers, GETs, JSON-RPC messages, stdout, stderr and exit status. The cases exercised direct BYOK generate, job and report, permissions, early Cloud-only rejection, and stdio initialize and tool calls. No bearer headers appeared on Unix requests, and the sandbox denied IP traffic and app launch.

The permanent Node comparison also checks direct and raw stdio headers against Bun over synthetic TCP, including closure of a mock direct SSE stream when the command exits. The scoped Rust, Node, Bun and npm acceptance gates and all three ad hoc bundle checks passed. [Refreshed startup samples](BENCHMARKS.md#b1-startup-after-the-mcp-wire-fix)
