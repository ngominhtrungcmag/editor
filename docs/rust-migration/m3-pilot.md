# M3 native media pilot

M3.01 and a PCM16 subset of M3.03–04 ran locally against baseline `c04e380`. Full M3 and default activation remain **HOLD**. The editor, Electron main, DAPI and CLI continue using their existing implementations. Roll back the experiment by leaving the pilot uninvoked or reverting the assigned manifest, worker and script changes. The pilot creates no project state.

## Boundary and verification

- Import `createMediaHost()` from `scripts/rust/m3/host.mjs` in a trusted Node process. Call `setProject(projectId, revision)` and await `run({operation, wav, ...options})` for a supplied in-memory Buffer. `slice` and `analysis` take integer frame bounds `start` and `end` with an exclusive end. `analysis` also takes `peaksPerSecond` and returns silence spans in peak indices relative to the start. The caller owns applying results and must verify the current project and revision at application time.
- The host uses the fixed release executable under `rust/target/release`, empty argv and environment, private stdio and an ignored stderr. A little-endian u32 length prefixes each frame. Handshake checks the protocol version, expected build version, OS, architecture and capabilities. Requests carry a numeric ID, project and revision, deadline, operation options and WAV bytes. Replies echo the request ID and carry a typed status and operation result. Only `probe`, `slice` and `analysis` are accepted. The worker accepts bytes over its pipe only.
- The worker accepts mono/stereo RIFF PCM16LE, 8–192 kHz, up to 16 MiB per WAV. It validates the chunk layout and uses a view of the PCM already in the bounded request allocation. Slices cap at 65,536 frames. Analysis caps at 1,000 peaks per second and 65,536 output peaks. Inputs outside this envelope need the existing backend. Streaming decode and cache behavior remain open.
- One request occupies the slot. Cancelling, hitting the deadline or breaking the protocol retires and reaps the child before the slot is released. A later request may spawn a fresh worker. A response is discarded if the selected project or revision changed while the job was in flight. Tests force a fake project A reply to arrive after switching to B at the same revision, then exercise a stale revision and a switch away and back. The release test checks distinct L/R samples at a nonzero start, the first and last returned frame, the exclusive end and the last frame in the file.
- The release harness uses actual Mediabunny through the existing DAPI probe handler with local asset bindings and executes the runtime TypeScript peak and silence functions. Exact differential tests cover mono, stereo, odd ancillary chunk padding and a generated 16,000,044-byte WAV. At 73 peaks per second the native frame range `[19547, 48325)` matches a separately cropped TypeScript oracle with 48 peaks. Mediabunny's seconds-based range on the original stereo WAV produces 51 peaks. Keep all production time ranges in TypeScript. Probe compares container, MIME, codec, timestamps, sample rate, channel count and duration. DAPI packet statistics, tag mapping, asset identity and full tool behavior lie outside the pilot result.

## Backend spike

| Backend | Local evidence | Codec and distribution scope |
| --- | --- | --- |
| Pilot Rust PCM16 | Release process passed byte, metadata, peak and silence comparisons | Mono and stereo PCM16LE WAV only. MPL-2.0 workspace code, no new Rust dependencies. |
| FFmpeg sidecar candidate | Local ffprobe 9.1 agreed on WAV codec, channels, sample rate, frame count and duration to its printed precision. Its decoder list includes PCM16LE, AAC, FLAC, Opus, H.264, HEVC, VP9 and AV1. | The installed build reports GPL-3.0-or-later and enables GPL components. Only generated WAV was exercised. Packaging, codec and redistribution review remain open. |
| GStreamer candidate | Local GStreamer CLI tools were unavailable. | Codec coverage depends on the selected plugin build. Distribution review would cover core, plugins and bundled dependencies. |
| Rust codec libraries | No local Hound or Symphonia source was available in the Cargo cache. | Evaluate WAV compatibility and broader format/codec coverage with pinned features and dependency licenses before selection. |

The pilot uses the small Rust PCM parser for the measured envelope. Broader or corrupt media parity, thumbnail/filmstrip seeks, rotation/SAR/color/VFR, long streaming and cache invalidation, indexing, DAPI integration, cross-platform packaged smoke, signing, license approval and promotion remain **HOLD**. No FFmpeg or GStreamer artifact is included.

## Reproduction

From the repository root with existing npm dependencies and the pinned Rust toolchain installed:

```sh
node scripts/rust/m3/test.mjs
(cd rust && cargo fmt --all -- --check && cargo clippy --workspace --all-targets --all-features --locked -- -D warnings && cargo test --workspace --locked)
node scripts/rust/m3/bench.mjs > docs/rust-migration/m3-bench.json
npm run test --workspace @diffusionstudio/dapi -- --no-cache
```

[m3-bench.json](m3-bench.json) records the executable, sources and fixture hashes, platform, versions, optional ffprobe output, three warmups and 20 timed pairs per workload with alternating order. Native timing includes the host copy, private-pipe transfer and response validation. TypeScript timing includes Blob creation and Mediabunny setup and processing. Fixture generation, result comparison and the separate ffprobe check are outside the timed calls. Cold probe measures the first request including worker spawn and handshake, and the first TypeScript probe after module import. Timing is wall-clock from one local machine.

The DAPI package suite passed 52 tests. Existing M1 native and WASM parity passed 1,011 fixtures each plus fallback checks, with the generated loader directed under `rust/target` for isolation.

On Apple M5 Pro arm64 with Node 26.15.0, the bounded 83.33-second WAV analysis measured 21.24 ms native versus 143.92 ms TypeScript p50, and 102.33 versus 317.15 ms p95. Warm probe measured 0.250 versus 0.219 ms p50, and 0.942 versus 0.403 ms p95. Cold probe measured 10.10 versus 3.84 ms. Bounded analysis was faster in the pilot; probe was slower. The recorded Cargo.lock SHA-256 is `9e3a58869c61ff74d9f519d37a03f4a064a6a686412fc82a5917b7b9ceb0f917`.
