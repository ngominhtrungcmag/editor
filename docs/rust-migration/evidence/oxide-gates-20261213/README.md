# Oxide local gate evidence · 2026-12-13

The measured checkout was `c04e3806d82163461129bb76059016d69296dbc0` plus the frozen local changes and independently reviewed pilot deltas. M2.05, M3 and M4 promotion remain **HOLD**. The TypeScript editor, Mediabunny DAPI and Canvas renderer own production execution. [Gate decisions](../../STATUS.md#december-13-local-gate-follow-up-status) · [Historical pilot archive](../oxide-20261213/README.md).

The host was macOS arm64 (Darwin 27.3.0), Apple M5 Pro (15 logical CPUs, 24 GiB), Node 26.15.0 and npm 11.21.3. Desktop runs used Electron 43.1.1, Chromium 150.0.7871.114 and embedded Node 24.18.0. WebGPU ran on Apple Metal 3 hardware. Release pilots used Rust/Cargo 1.99.0 and wasm-bindgen 0.2.117. Mediabunny was 1.50.6. Versions, source and artifact hashes, run and log hashes, and exact thresholds are recorded alongside the raw samples. [Provenance](provenance.json) · [Recomputed percentiles and gates](measurements.json) · [Benchmark tables](../../BENCHMARKS.md#december-13-local-gate-follow-up-measurements).

## M2.05 retained heap

Run `node scripts/benchmarks/m2-retain-test.mjs --output <new-private-directory>` from each frozen dependency state. Freeze the harness, Electron, pointer variants and reconciler. Each dependency state contains baseline and candidate pointer runs. Compare like pointer with like pointer. The two reports have 82 matching run digests and 94 independently rehashed snapshots each. The only bundled input difference is the Koota ESM byte content. FFmpeg is outside this workload. The before arm's archived lifecycle reconstruction matches both bundle sets and still differs from the historical reference HEAD. The after arm differs in the archived Koota input and renderer bundles. Historical replay was skipped.

| Dependency state | Exit | First-block medians at 35 cycles, baseline / candidate pointer | Samples |
| --- | ---: | ---: | --- |
| Before SparseSet correction | 1 | 1,131,496 / 1,127,814 bytes | [JSON.gz](m2-baseline.json.gz) |
| After SparseSet correction | 1 | 717,036 / 712,512 bytes | [JSON.gz](m2-candidate.json.gz) |
| Smoke | Exit file absent, report `SMOKE_PASS` | Cold and allocation smoke | [JSON.gz](m2-smoke.json.gz) |

Both full runs exit 1 because all 58 unprofiled measured runs in each dependency state exceed 524,288 bytes of disposed cycle 0 to cycle 35 renderer post-GC growth. Each full run separates cold and diagnostics, then measures 20 alternating 35-cycle pointer pairs after three warmup pairs and three pairs each at 50, 100 and 200 cycles. Each sample starts a fresh Electron process and profile. The Koota correction establishes a reproducible reduction of 36.6% and 36.8% at 35 cycles. The measured heap gate remains HOLD. Samples and retainer summaries retain snapshot sizes and digests, with dump paths removed and allocation bundle URLs normalized. Heap dumps and original reports stay local. [Rollback](../../ROLLBACK.md#december-13-gate-follow-up-rollback).

## M3 media

| Pilot | Command | Exit | Scope | Samples |
| --- | --- | ---: | --- | --- |
| Bounded WAV | `node scripts/rust/m3/bench.mjs` | 0 | Exact bounded PCM16LE comparison, probe and analysis timing | [JSON](m3-base.json) |
| Codec smoke | `node scripts/rust/m3/probe-test.mjs` | 0 | 17 valid exact metadata comparisons and two matching malformed outcomes | [JSON.gz](m3-codec-smoke.json.gz) |
| Codec benchmark | `node scripts/rust/m3/probe-test.mjs --bench` | 0 | 13 valid exact metadata comparisons, including one long, and two matching malformed outcomes | [JSON.gz](m3-codec.json.gz) |
| PCM streaming | `node scripts/rust/m3/stream-test.mjs --bench` | 0 | Exact short seconds-range and 15-minute PCM results | [JSON](m3-stream.json) |
| Desktop adapter | `node scripts/rust/m3/adapter-launch.mjs --benchmark` | 0 | Fixture-only WAV probe digests match, other sampled operations use TypeScript | [JSON](m3-adapter.json) |

Short timing cases use three warmup pairs and 20 measured alternating pairs. Long codec and streaming cases use three warmups and three measured pairs. Long adapter has three timed pairs and no separately recorded long warmup. Cold observations are separate. The bounded WAV timings include IPC and copies. Codec times include process startup and JSON parsing and exclude fixture creation, hashing and oracle comparison. Both codec runs use identical verified FFmpeg/ffprobe 9.1 binaries. The subprocess runs directly with file protocol only, a five-second timeout and 1 MiB output cap for standard queries. AV1 packet-data queries use 1.5 seconds and 64 KiB and validate the hex dump rows consumed by the bounded sequence header parser. Child failures discard their output. Direct FFprobe sampling has no child RSS measurement. Any whole-Node RSS or older measurements are invalid as evidence for this run's child RSS gate. Memory stays HOLD.

Native observations and DAPI-compatible metadata are recorded independently. For the base AV1 WebM sample, native `av01.0.00M.08` and DAPI-compatible `av01.0.18M.08` are both retained. Smoke includes BT.709 and 10-bit fixtures, including 640×360 headers split across dump rows. The sampled HEVC native entry is `hvc1.1.6.L30.90`, with DAPI compatibility `hev1.1.6.L30.90`. The smoke avc3 fixture is `avc3.42c00a` in both. Malformed and unsupported packet layouts fail closed when required metadata cannot be established. The timed codec fixtures miss the latency bounds. Seek, thumbnail, backend selection, packaging, signing and distribution remain unproven.

Streaming performs bounded 64 KiB block reads, with a 65,536-peak cap and host-derived expected count. Timeout, cancellation, stale revision, corrupt input, wrong count and empty-range block marker rejection are covered. Timing disables the cache and includes spawn on each request after fixture creation. The short case regresses and the 15-minute case meets both local numeric latency bounds. Native peak memory and workflow gain remain unproven. The binary is guarded for macOS/Linux and has an unsupported entry point elsewhere. Actual execution here was on macOS arm64. The desktop adapter guard selects the fixed worker for eligible fixture WAV probes and uses existing TypeScript paths for grab, filmstrip, waveform and thumbnail. Both measured adapter sizes miss 20% median gain, and no end-to-end workflow pair is available. Local fixture coverage leaves production routing on HOLD.

## M4 graphics

| Pilot | Command | Exit | Scope | Samples |
| --- | --- | ---: | --- | --- |
| SceneIR v1 | `node scripts/rust/m4/test.mjs` | 0 | Three local goldens and unsupported/device-loss fallback | [JSON](m4-base.json) |
| Paint | `node scripts/rust/m4/paint-test.mjs` | 0 | Five goldens, minimum channel SSIM 0.999009, zero missing interior and edge pixels | [JSON](m4-paint.json) |
| Text first attempt | `node scripts/rust/m4/text-test.mjs` | 1 | ENOENT hashing the esbuild `(disabled):` input before Electron launched | [Source hash and reason](provenance.json) |
| Text hardware rerun | `node scripts/rust/m4/text-test.mjs` | 0 | Exact short and long Canvas/atlas RGBA, all fallback checks equal | [JSON](m4-text-final.json) |
| SceneIR v1 performance | `node scripts/rust/m4/perf-test.mjs` | 0 | 4 eligible WebGPU and 18 Canvas-only workloads | [JSON.gz](m4-perf.json.gz) |

The SceneIR baseline JSON begins after a one-line console status. Text provenance hashes disabled virtual keys deterministically and still hashes real inputs. The hardware rerun records actual Apple Metal rendering and a device-loss Canvas fallback. CSP blocked the external font request. The offline oracle uses the repository's Inter assets and platform-dependent fallback fonts. Rust v1 text remains unsupported. Paint and text use 20 measured short pairs after three warmups and three measured long pairs after three warmups for the long cases. Raw reports include setup and cold timing separately. Their visual results cover the sampled fixture types and local fonts. Full compositing, export, workflow gain and wider device coverage remain open.

The full performance matrix measures 20 short samples and three two-second sustained runs after three warmups, with alternating arm order. Capture waits for raw premultiplied RGBA readback. Preview completion uses a GPU queue fence and next-animation-frame latency. All eligible short and sustained GPU samples verify actual WebGPU. All 16 parity captures have matching Canvas hashes, zero alpha error and zero missing pixels. Sustained preview and capture each contain 1,080 WebGPU frames. The 18 Canvas-only workloads exceed the v1 1,024×1,024 dimension or 128-node limit, or contain unsupported features. Device destroy returned Canvas with reason `device-lost`. Explicit reset restored WebGPU. Resize, project switch and disposal passed. Regression checks cover loss after short sampling, unexpected-backend rejection during parity, current-frame RGBA after surface reuse and the 1×1 alpha-64 paint loss control. The final matrix misses both gain gates on all four GPU workloads. Only one passes both p95 bounds. SceneIR v1 also limits nested depth to eight. Electron process RSS and committed Wasm samples cover this short synthetic run. GPU VRAM and longer production resource budgets remain open.

## Acceptance logs

The streaming binary hash is retained from the timed run. The generated binary was unavailable for the final hash recheck.

The actual root `npm test` exited 0 with 543 tests across eight workspaces. The disposable mirror npm test exited 1 due to the sandbox socket `EPERM` and watcher `EMFILE` failures, plus four mirror module-scope failures that passed on a focused retry. The root run supersedes that result. Mirror npm check, lint, web build, desktop build, Rust parity, Cargo format, Clippy and Cargo workspace tests exited 0. Root M2 retain self-test, M3 worker (9 tests), adapter (7), long streaming (10), M4 paint regression and M4 performance regressions all exited 0. [Check and log hashes](provenance.json).

Read gzip reports with `gzip -dc <report.json.gz>`. Each transformed artifact records the SHA-256 of the original report, the retained JSON and the stored bytes. Uncompressed large reports, heap dumps and machine-only check logs stay in local acceptance storage.
