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
