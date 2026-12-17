# Oxide local pilot evidence · 2026-12-13

The product source freeze is `c04e3806d82163461129bb76059016d69296dbc0` with the frozen working changes and untracked M3/M4 pilot files. The integration worktree reports `2ed4e76cbc0c506136316f9f08fc80dd7d068392` above synthetic snapshot `d0467c8`. Those squad-devkit commits identify the test checkout. [Provenance](provenance.json) records the six verified document preimages, 32 current source hashes, including both M4 regressions, and preserves the 30 historical source hashes separately. It also records the baseline, environment, input hashes and archive hashes. Each run records its own source, fixture and artifact identifiers as available.

The host was macOS arm64 (Darwin 27.3.0), Apple M5 Pro, 24 GiB RAM, with host Node 26.15.0. Desktop runs used Electron 43.1.1, Chromium 150.0.7871.114 and embedded Node 24.18.0. GPU runs used Apple Metal 3. Rust was pinned to 1.99.0, Wasm binds used wasm-bindgen 0.2.117 and media oracles used Mediabunny 1.50.6. The probe spike used local FFmpeg/ffprobe 9.1. No controlled thermal or power record was captured for this round. Platform, binary and workload details are in the raw reports.

Run from the repository root in a verified disposable copy with matching dependencies and the pinned toolchain. Run desktop cases sequentially in a session that can launch Electron with GPU support. The output directory for M2.05 must be new and outside the migration evidence tree. Use a private local location for those snapshots.

| Run | Command | Result | Raw |
| --- | --- | --- | --- |
| M3 baseline | `node scripts/rust/m3/bench.mjs` | Local bounded WAV comparison | [JSON](m3-baseline.json) |
| M4 baseline | `node scripts/rust/m4/test.mjs` | PASS for the v1 offscreen subset and fallback | [JSON](m4-baseline.json) |
| M2.05 retention | `node scripts/benchmarks/m2-retain-test.mjs --output /path/to/new-private-directory` | HOLD, exit 1 for the 512 KiB heap gate. All 94 local snapshots verified. | [JSON.gz](m2-retain.json.gz) |
| M3 codec probe | `node scripts/rust/m3/probe-test.mjs --bench` | Completed, exact metadata gate failed | [JSON](m3-probe.json) |
| M3 streaming | `node scripts/rust/m3/stream-test.mjs --bench` | Exact fixture parity, mixed performance | [JSON](m3-stream.json) |
| M3 desktop adapter | `node --test scripts/rust/m3/adapter-test.mjs` and `node scripts/rust/m3/adapter-launch.mjs --benchmark` | Seven targeted tests and the desktop benchmark passed. Probe latency gates failed. | [Desktop JSON](m3-adapter.json) |
| M4 paint (historical) | `node scripts/rust/m4/paint-test.mjs` | PASS for local visual and fallback checks | [JSON](m4-paint.json) |
| M4 text | `node scripts/rust/m4/text-test.mjs` | PASS for local text and fallback goldens | [JSON](m4-text.json) |
| M4 performance (historical) | `node scripts/rust/m4/perf-test.mjs` | Completed, initial local performance report | [JSON.gz](m4-perf.json.gz) |

The canonical M4 desktop runs used the following commands. Both exited 0.

| Run | Command | Result | Raw |
| --- | --- | --- | --- |
| M4 paint | `node scripts/rust/m4/paint-test.mjs` | PASS on five goldens. Zero missing edge or interior pixels. | [JSON](m4-paint2.json) |
| M4 performance | `node scripts/rust/m4/perf-test.mjs` | COMPLETE. Four GPU workloads, 18 Canvas workloads, 2,160 sustained WebGPU frames and 16 exact parity captures. Promotion HOLD. | [JSON.gz](m4-perf2.json.gz) |

The intermediate paint run exited 1 on a nested-clips edge false positive. Its original `oxide-resume-paint.json` stays in the local plan directory. The previous archives remain available for comparison. The targeted checks `node scripts/rust/m4/paint-regression.mjs` and `node scripts/rust/m4/perf-regression.mjs` both exited 0. They cover deletion of an isolated 1×1 alpha-64 pixel, AA controls and fail-closed GPU sampling and parity after device loss.

Use `gzip -dc m2-retain.json.gz`, `gzip -dc m4-perf2.json.gz` or `gzip -dc m4-perf.json.gz` from this directory to read the compressed JSON. M4 baseline JSON was extracted from the local log. The M2 archive omits local snapshot paths and replaces absolute bundle URLs with `file:///local-build/rust`. Snapshot names, sizes, digests, allocation data and summarized retainer graphs are preserved. The probe archive uses relative names for generated fixture paths. Heap dumps stay local.

See the [measurements and limitations](../../BENCHMARKS.md#december-13-local-integration-measurements), [task decisions](../../STATUS.md#december-13-local-integration-status) and [rollback steps](../../ROLLBACK.md#december-13-pilot-rollback).
