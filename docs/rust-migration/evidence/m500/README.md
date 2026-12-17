# M5.00 Canvas/Mediabunny export evidence

M5.00 is **HOLD** after two Electron rounds. The following commands document the archived harness on macOS with workspace dependencies, FFmpeg with libvpx VP9, and FFprobe. The manager ran Electron with its renderer sandbox enabled.

```sh
node scripts/benchmarks/m500.mjs --self-test
node scripts/benchmarks/m500.mjs --preflight
M500_CONDITIONS='AC, no pmset thermal warning, shared desktop uncontrolled background load, default GPU' node scripts/benchmarks/m500.mjs --run
npm run check
npm run lint
npm test
git diff --check
```

`--preflight` bundles both entry points, checks generated TSX syntax, generates and probes the source media, and checks decoded pixels of both footage inputs. It runs without Electron. The full run creates a unique `run-*.ndjson` here before launching any case. It appends the manifest, case starts and exits, and each sample’s timings and validation. A failed sample ends its case, retains completed timings and available failure details, and the launcher continues through the other cases. A crash or timeout leaves the last sample-start record and any prior completed records. A global setup failure records all blocked cases. The command exits nonzero if any case fails.

The manifest records HEAD, hashes for benchmark source and production encoder inputs, a tracked workspace diff hash for app/package code, generated source and media SHA-256, seed, license, media commands, host, and fixed oracle thresholds. All footage, audio and projects are generated locally. VP9/libvpx supplies the synthetic input footage and PCM supplies the tone. Canvas/Mediabunny exports AVC MP4 with AAC where enabled. WhyGrain is a synthetic two-scene proxy with footage, graphics, captions and audio. The project opens and compiles once per sample, and each scene is mounted to its own capture world and exported to its own file in authored order. The final frame of the intro and first frame of the outro bracket the scene boundary.

Every case gets a new Electron process and temporary profile, then one first-run export, three warmups and ten measured samples. Each sample opens and compiles a fresh project directory. Output parity checks decoded frame count and ordered timestamps, visible regions at the first, middle and last frames and both sides of each cut, and AAC timing and decoded tone and quiet windows where applicable. A case receives a summary only after every sample passes. The launcher removes its temporary profiles, OPFS outputs, bundles and generated inputs. NDJSON stays here.

Span timestamps are monotonic milliseconds relative to their respective process time origins. The wall measurement starts before project resolution and ends when main observes file close, adjusted for the measured renderer tail after the final close. It includes Electron IPC overhead. Renderer load is logged separately. RSS is a simultaneous sum of resident KiB across the Electron process tree at each available `ps` snapshot, with 50 ms periodic sampling plus boundary snapshots. Peaks may occur between snapshots. Summary uses nearest-rank p95 over ten measured samples.

The manifest classifies spans. Resolver and asset warmup cover overlapping decoder, media load and HTML readiness waits. Video submission includes queueing and backpressure. Frame construction is a JS-visible proxy for copy or conversion. Device copy, color conversion and hardware encode are unavailable as independent measurements. Mux finalization includes codec flush and stream I/O. File-close and flush spans are nested waits where emitted. Use the wall endpoints for elapsed time because spans overlap. The HTML case exercises the existing Chromium CanvasDrawElement path intended for fallback from future native export. Output validation runs after timing ends.

## Round 1 and final rerun

[Round 1 NDJSON (gzip)](run-1797212056645-33521.ndjson.gz) records four completed cases and cold-sample failures in `overlay-aac` and `whygrain-proxy`. The overlay covered the top-right corner of the destination color region in both footage scenes. At the 480 × 270 validation size, rounding gives a 58 × 43 region with 26 × 16 pixels under the overlay, matching the recorded occupancy of 0.8332 against 0.95. For round 2, the 490 × 240 overlay moves from y=60 to y=320 and its green pixel probe follows it. The footage regions and their thresholds stay fixed.

All three AAC scenes reported packet timestamps from 0 to 2.069333 s against 2.000000 s of video. The 69.333 ms endpoint excess exceeds the 33.333 ms gate. `computeDuration()` measures the last packet's timestamp plus its duration. Round 1 rejected the packet timing before audio decode, so its evidence cannot establish decoded drift or attribute the excess to AAC padding, the encoder input, or muxing. Round 2 retains the packet gate, records decoded endpoints against the same video endpoints, and collects the existing tone, quiet and sample-count checks even after a packet timing failure. Run the same `--run` command for round 2. A case with excess packet drift still fails and has no timing summary.

## Final gate

[Round 2 NDJSON (gzip)](run-1797212229538-48422.ndjson.gz) reproduces both cold-sample failures. The overlay moved down to y=320, but at 480 × 270 its left edge is x=330 and its top is y=80. The destination probe spans x=298–355 and y=59–101, leaving 26 × 22 pixels covered in the 58 × 43 region. Occupancy fell from 0.8332 to 0.7706 against the 0.95 minimum in the overlay and WhyGrain intro scenes at frames 0, 29, 30 and 59.

In the overlay, WhyGrain intro and WhyGrain outro scenes, video spans 0 to 2.000000 s. Both AAC packet and decoded endpoints span 0 to 2.069333 s in all three scenes. The 69.333 ms excess fails the 33.333 ms gate. Each decoded tone and quiet window contains 31,200 samples, with tone RMS 0.141302 and quiet RMS 0. The evidence confirms the excess reaches decoded audio. Its origin in encoder input, codec padding or muxing remains unresolved.

The four successful cases have independent summaries in each round. Both AAC cases stopped at the cold sample and have no aggregate timing or RSS summary. [Round 1 and round 2 measurements](../../BENCHMARKS.md#m500--round-2-results).

## Archive replay

Use a disposable checkout at HEAD `c04e3806d82163461129bb76059016d69296dbc0`. Set `archive_root` to the absolute path of the original workspace, which holds the local-only `.squad/plans/m500-inputs.patch` and archived harness patches. The input patch itself has SHA-256 `5f893f2c1aeea737903511009980e1f35a7a8dd20cad40ee1e7615e3de8eccf4`. Both manifests record SHA-256 `f85032efd961b8f72140a803a9195062ae361368f23f1ef49d26db109203ac38` over the trimmed output of `git diff --binary HEAD -- apps packages patches package-lock.json`.

```sh
git apply "$archive_root/.squad/plans/m500-inputs.patch"
git apply "$archive_root/docs/rust-migration/evidence/m500/restore-round-2.patch"
node scripts/benchmarks/m500.mjs --self-test
# For round 1, continue from the round 2 checkout.
git apply "$archive_root/docs/rust-migration/evidence/m500/restore-round-1.patch"
node scripts/benchmarks/m500.mjs --self-test
```

The full replay matched all four changed tracked files byte for byte against the measured workspace and reproduced the workspace diff in both rounds. Each round matched all nine file hashes in its manifest and passed its offline self-test. The disposable checkout was removed. M6.01 deterministic agent-loop profiling can proceed independently while M5.00 remains on HOLD.

The archived reports retain all 199 records per round. Each report replaces four host-specific temporary path prefixes with `<M500_TMP>/`. Use `gzip -dc` to read the NDJSON.

| Archive | SHA-256 |
| --- | --- |
| Round 1 | `00fa22b523bff39d60601195f2e9fbe1b47ce25c7d8667939a53e6817963a61c` |
| Round 2 | `bd9cc2baf7c01a9632c29b7310c134f14ef85d5e8a32e1f634a0b701876d5720` |

The trial handoff reports passing `npm run check`, `npm run lint` (three warnings) and `npm test`. Archive verification used patch application, input hash comparison, both offline self-tests and gzip round-trip checks. The Electron trial budget is exhausted.
