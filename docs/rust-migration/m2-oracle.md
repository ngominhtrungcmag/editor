# M2 release benchmark and parity oracle

Use the [archived freeze](m2-baseline.json) for candidate comparisons. Run from the repository root with the installed dependencies and an Electron-capable desktop session. Use the post-M1.5 working tree before editing M2 production source. The launcher checks reconciler blob `0287cdb2672a01c1d14d9ef9e0236ec543c78cac`, builds minified Electron renderer and worker bundles, and records working-tree SHA-256 and Git blobs alongside HEAD. The launcher returns a JSON result after the run passes. Progress and failures go to stderr.

```sh
out=$(mktemp -d)
node --test tests/parity/m2-contract.test.mjs tests/performance/m2-fixture.test.mjs
node scripts/benchmarks/m2.mjs --baseline --smoke --build-only
node scripts/benchmarks/m2.mjs --baseline --smoke > "$out/m2-oracle-smoke.json"
node scripts/benchmarks/m2.mjs --baseline > "$out/m2-baseline.json" 2> "$out/m2-oracle-baseline.txt"
node scripts/benchmarks/m2.mjs --profile --reference "$out/m2-baseline.json" > "$out/m2-oracle-profile.json" 2> "$out/m2-oracle-profile.txt"
node scripts/benchmarks/m2-flame.mjs "$out/m2-oracle-profile.json" mixed-1000 > "$out/m2-oracle-flame.svg"
```

Keep the historical pre-edit 35-cycle replay in its own evidence file. The M2 benchmark exercises the existing editor in a fresh offline BrowserWindow with synthetic local input and the production desktop compiler. The harness checks the Rust math setting is unset and blocks Electron network requests.

## Paired release runs

Use a JSON object that maps each changed, bundled production path to its exact candidate Git blob from `git hash-object <path>`. Use an empty object to verify the runner with an A/A comparison. The launcher reconstructs the baseline arm from `git show HEAD:<path>` only for those paths after checking that the HEAD bytes match the frozen reference. The working bytes of all remaining inputs must match the recorded freeze, including the dirty post-M1.5 reconciler. It checks the rebuilt baseline renderer and workers against the frozen bundle hashes. Keep the same machine, desktop geometry, dependency installation and harness for all runs.

```sh
node scripts/benchmarks/m2.mjs --compare --reference docs/rust-migration/m2-baseline.json --overrides docs/rust-migration/m2-overrides.json > "$out/m2-second.json" 2> "$out/m2-second.txt"
```

Compare runs both arms serially in alternating order. Each fixture gets a cold sample, three warmups, then 20 measured pairs on the 1,000-clip 1080p60 and five-minute stereo targets. Other release fixtures get five measured pairs. The interactive matrix covers 16 through 10,000 generated clips, nested Solid loops, a static loop variant, 30 fps, 4K, two scenes, keyframes and a clipped hero. The audio matrix covers production waveform and silence workers decoding 1, 5, 15 and 30 minutes of stereo PCM, 22.05 kHz mono, an envelope gap and a video-only file. `--smoke` uses the smaller matrix and two measured repeats per arm. The reference and comparison modes must agree on smoke versus full.

Each interactive cycle drives a pointer hold and movement through the timeline controller and render loop with up to 32 selected clips across visible tracks. It checks that every selected clip moved, checks undo and redo, then scrolls, zooms, scrubs and plays 30 steps. The simulation uses a fixed time step for deterministic playback and records real animation callback spacing, callback delay and frame work separately. Drop counts are estimates based on the scenario's frame budget. The workflow time includes scheduling waits and input, and per-system spans isolate playback, motion, transform, stage render and timeline work.

Golden checkpoints include timeline layout and row heights, collapse, resize, order and entity IDs, authored source IDs, snapping, trim and overlap, split boundaries, local and world matrices, bounds, culling, visibility, hit regions, animation values and scene pixels. Pixel hashes use a separate software readback surface after the timed workflow. The split's process-global pending token is tied to its stable local entity ID until persistence. The source check writes a real edit, undo and redo, verifies the full TSX bytes at each step and recompiles the saved edit in a fresh runtime world. Audio compares waveform bytes, envelope bytes and silence endpoints. Any missing or different checkpoint fails the run.

The profile arm adds operation counters in a dedicated bundle and collects 1 ms V8 CPU samples, bounded Runtime.getHeapUsage snapshots before project open and after the workflow and forced-GC lifecycle checkpoints, plus GC tracing events with usedHeapSizeBefore and usedHeapSizeAfter and their args for allocation estimates. It records per-frame callback and main-thread work, worker startup and request costs, process working sets and five additional lifecycle cycles without starting HeapProfiler sampling. The frozen probe labels the before snapshot “mounted before”. The snapshot precedes project open and mount, so the 11.3 MB net heap delta includes mount and workflow. The exported flame is the renderer CPU sample. The raw trace contains worker thread events while the worker counters report waveform buckets and silence frames. Heap deltas show net changes in the inspected renderer heap. MinorGC and MajorGC trace arguments can show heap bytes reclaimed at individual collections in the separate trace run when Chromium reports both sizes. These estimates cannot determine total allocated bytes or attribute allocations to call stacks. Working sets are snapshots and lifecycle runs are finite. Release qualification still requires separate historical regressions, a representative leak check and an engineering decision based on the module and end-to-end gates. The compare result reports ratios and gate decisions separately from exact parity.

The harness samples the editor's production playback, motion, transform, render and timeline systems with local canvases. It does not launch the packaged editor shell, exercise paid services or measure OS input delivery, display presentation or physical GPU frame drops.

The [final report](m2-results.md) records the paired release and extended lifecycle decisions. The [reproduction commands](m2-reproduce.md) identify the first and final candidate blobs.
