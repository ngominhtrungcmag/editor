# M3.04 opt-in waveform silence scan
## Triage
- Workstream: code
- Risk: moderate
- Complexity: moderate
- Needs human: no, local delegation authorized 2026-12-14
- squad-route: not configured
## Goal
Route DAPI waveform silence detection through Rust/Wasm on explicit experimental.rust.waveform true. Identical PNG and ranges, TS fallback. No speed gate for this opt-in.
## Findings
- apps/web/src/dapi/handlers/waveform.ts:11 and apps/web/src/index.tsx:46 show caller and store flag pattern.
- packages/runtime/src/media/transcode.ts:244,282 uses threshold and rounded minimum and exclusive trailing spans. Keep sampler :403 unchanged.
- packages/rust-bridge/editor.ts:4 and rust/crates/orbital-wasm/src/lib.rs:8 provide Vite optional loader and ABI 1. scripts/rust/build.mjs:38 generates loader. tests/parity/check.mjs:56 checks Wasm.
## Perspectives
- Principal engineer: inject scanner, avoid runtime dependency cycle, guard missing or invalid bindings and traps.
- Engineering manager: bound scope to scan and tests. No packaging, commits, pushes or unrelated changes.
- Technical lead: one worker for tightly coupled Wasm export and consumer. Preserve existing signatures for other callers.
- QA/QC: real bindings differential, default build without glue, disabled and failure paths.
- End user: same waveform tool and output, disable flag to roll back.
## Decisions
Optional callback returns flat u32 exclusive index pairs. JS owns thresholds and converts to spans after validation. No new dependencies or IPC.
## Tasks
- scout-wave-opt (codex fast, scout): gpt-6.2-sol default low risk and complexity read-only discovery done.
- dev-wave-scan (codex balanced, dev): gpt-6.2-sol default moderate risk and complexity bounded algorithm port and fallback. Files: rust/crates/orbital-wasm/src/lib.rs,packages/rust-bridge/editor.ts,packages/runtime/src/media/transcode.ts,apps/web/src/dapi/handlers/waveform.ts,tests/parity/check.mjs,packages/runtime/src/media/transcode.test.ts,apps/web/src/dapi/handlers/waveform.test.ts. Depends on: scout-wave-opt. Verify: `npm run rust:test:parity`
## Acceptance
- Exact scan parity for empty, threshold, min boundary, multiple and trailing runs. Flag off and broken loader/trap return original TS. Type checks runtime and web, build without glue, test real glue and fallback.
## Approvals
Local work only.
## Manual ops
None.
## Follow-up: M3.04 audio peaks
- Workstream: code
- Risk: moderate
- Complexity: moderate
- Needs human: no, existing authorized local opt-in
- squad-route: not configured
- Request: continue with the per-sample computation in packages/runtime/src/media/transcode.ts:435–475 using the same opt-in path at :245 and apps/web/src/dapi/handlers/waveform.ts:12. scripts/benchmarks/oxide-local.mjs:18 matches the exact call. Use scout-wave-opt findings and current local snapshot including untracked sources.
- Principal engineer: use a bounded stateless Wasm calculation per interleaved Float32Array. Keep decoder, range, chunk carry, final flush and resource cleanup in JS. Only commit validated output, fallback on same chunk.
- Engineering manager: single owner for algorithm and tests, no new flag or dependency.
- Technical lead: optional ABI 1 export with independent stale-loader fallback. Preserve existing scan behavior.
- QA/QC: both Wasm builds, mixed channel and fractional boundaries, trap midstream, existing Electron harness, TS checks and web build.
- End user: no DAPI or default behavior change. Rollback via same flag.
- dev-wave-peaks (codex balanced, dev): gpt-6.2-sol default moderate risk and complexity bounded PCM port. Files: rust/crates/orbital-wasm/src/lib.rs,packages/rust-bridge/editor.ts,packages/runtime/src/media/transcode.ts,apps/web/src/dapi/handlers/waveform.ts,tests/parity/check.mjs,packages/runtime/src/media/transcode.test.ts,apps/web/src/dapi/handlers/waveform.test.ts,scripts/benchmarks/oxide-local.mjs. Depends on: dev-wave-scan. Verify: `PATH="$HOME/.cargo/bin:$PATH" npm run rust:test:parity`
- Acceptance: exact output with real Wasm and TS on split frames across blocks, same results on unavailable/error with no skipped or duplicated samples, no full-file PCM. No source changes outside file list. Build and test locally only.
## Follow-up: Electron proof
- Request: verify M3.04 actual decoded data in renderer. scripts/benchmarks/oxide-renderer.js:100–135 currently compares TS to native WAV only. oxide-main.js:50–59 asserts digest. oxide-local.mjs:38 bundles renderer.
- test-wave-electron (codex balanced, tester): gpt-6.2-sol default moderate complexity, low risk, test only. Files: scripts/benchmarks/oxide-local.mjs,scripts/benchmarks/oxide-renderer.js,scripts/benchmarks/oxide-main.js. Depends on: dev-wave-peaks. Verify: `PATH="$HOME/.cargo/bin:$PATH" npm run rust:build:wasm && node scripts/benchmarks/oxide-local.mjs`
- Acceptance: existing command still works without generated glue. With production glue also require actual Wasm peaks and silence on long WAV, byte-exact PNG and intervals. Keep native proof.

## Follow-up: Measure decoded waveform Wasm
- Request: continue local Rust migration on M3.04. User approved delegation this session. squad-route: not configured. Moderate complexity, low risk benchmark. No rollout.
- Findings: scripts/benchmarks/oxide-renderer.js:107-115 times waveformAsset but :128,152 discard Wasm timings. scripts/benchmarks/oxide-main.js:50-68 checks long parity only.
- Principal engineer: reuse same decoded workflow with identical input, exclude loader startup and digest. Keep native proof.
- Engineering manager: measure before promoting. One isolated worker.
- Technical lead: test-wave-times (codex balanced gpt-6.2-sol default profile, moderate complexity paired measurements). Own scripts/benchmarks/oxide-renderer.js,scripts/benchmarks/oxide-main.js. Depends on test-wave-electron.
- QA/QC: require actual kernels and exact output per sample, validate finite timing. Run node scripts/benchmarks/oxide-local.mjs with and without generated glue.
- End user: preserve disabled default and existing fallback.
- Acceptance: warm paired short and long timing samples with alternating order and medians, identical PNG and intervals. No production changes.

## Follow-up: Quantize decoded peaks in Rust
- Request: incremental Rust port in isolated worker. Moderate risk and complexity. squad-route: not configured.
- Findings: rust/crates/orbital-wasm/src/lib.rs:56-100 returns f64 maxima. packages/runtime/src/media/transcode.ts:461-514 quantizes in JS. packages/rust-bridge/editor.ts:28 selects optional export. scripts/benchmarks/oxide-renderer.js:130 uses real bindings.
- Principal engineer: use a distinct optional byte export. Preserve legacy bindings for old clients and old glue fallback. No new state in Wasm. Max commutes with clamped floor for finite nonnegative samples. Reject NaN blocks for TS handling.
- Engineering manager: single worker for tightly coupled internals. Do not promote.
- Technical lead: dev-wave-bytes (codex balanced gpt-6.2-sol default profile, bounded port). Depends on test-wave-times. Own rust/crates/orbital-wasm/src/lib.rs,packages/runtime/src/media/transcode.ts,packages/runtime/src/media/transcode.test.ts,packages/rust-bridge/editor.ts,tests/parity/check.mjs,scripts/benchmarks/oxide-renderer.js,apps/web/src/dapi/handlers/waveform.test.ts.
- QA/QC: exact bytes across boundaries, clipped/nonfinite values, failed block fallback, parity and Electron.
- End user: identical results and flag, no public contract change.
- Acceptance: compact one-byte bins in opt-in renderer, real parity and legacy fallback preserved. No default switch.
## Follow-up: Legacy benchmark and worktree verification
- Request: existing generated loader in main lacks byte export, avoid breaking old harness. Same files as dev-wave-bytes. Accept old loader in harness using original Float64 checks, prefer bytes and enforce Uint8Array for new. Ensure manager can run real Electron.
