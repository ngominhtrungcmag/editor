# M2.06 renderer cache budget

**HOLD** at `c04e3806d82163461129bb76059016d69296dbc0` on the existing dirty graph. The test-first attempt stopped before a runtime change because Electron could not launch.

| Attempt | Command | Result |
| --- | --- | --- |
| Electron preflight | `node_modules/.bin/electron --version` | Electron terminated with SIGABRT. Escalated invocation failed to obtain approval. |
| Bundled baseline | `node scripts/benchmarks/m206.mjs` | Electron terminated with SIGABRT before any renderer output. Escalated invocation failed to obtain approval. |
| Bundle check | `node scripts/benchmarks/m206.mjs --build-only` | Exit 0. Main SHA-256 `9837f4453b9bf3eb8866f156da59987222bf8c113730031f199db112319a7d23`. Renderer SHA-256 `1ecbe5422ddf9cf6898437629cea5a62dd2812858cedb1519521a2d8aab6e4e9`. |

Run the current-graph baseline on the Electron host from the repository root.

```sh
node scripts/benchmarks/m206.mjs > /tmp/m206-baseline.json
```

The baseline probe schedules two live video decoders and one sequence decoder concurrently, seeks forward and backward, and runs a WebGPU shader over the sequence. It records per-frame RGBA hashes, encoded fixture and bundle input hashes, atlas and rotation canvas bytes, source texture bytes, elapsed times and sampled process-tree RSS. It disposes the handles each cycle and periodically reloads the renderer. Temporary bundles and the Electron profile are removed on exit. Codec, WebGPU and renderer execution remain unverified on this host.

Candidate implementation, independent A/B, masked-effects pool coverage, aggregate pressure and LRU, oversized fallback, rollback parity and production scene lifecycle verification are open. There are no raw renderer measurements from the failed launches.

Workspace verification on the same graph. `npm run check` and `git diff --check` exited 0. `npm run lint` exited 0 with three unused-variable warnings in `apps/web/src/projects/edits.ts`. `npm test` stalled after the CLI Vitest startup banner and was interrupted (exit 130). The benchmark temporary directories were cleaned by the runner.

## Candidate handoff

The manager collected the pre-change renderer baseline at the same HEAD in `.squad/plans/m206-base.json`. It reports 198,144,000 sampled decoder and shader-source cache bytes, 1,199.81 ms wall time, 16.80 ms frame p95, and 552,320 KiB peak sampled process-tree RSS.

Run the candidate gate from the repository root on the same Electron host.

```sh
node scripts/benchmarks/m206.mjs --compare .squad/plans/m206-base.json > /tmp/m206-candidate.json
```

One bundle runs three fresh Electron processes. The disabled policy is the RGBA oracle. The bounded policy uses 128 MiB and must evict under concurrent decoder pressure in every cycle. The 512 KiB policy forces the same draws through uncached atlas, shader, and layer allocations. The probe verifies LRU order with real frame atlases before the bounded run and checks exact fixture and RGBA hashes across all arms. This includes a real masked grayscale effect, backward seek after transferring a live split decoder, active-scene replacement, scene removal, world destruction and periodic renderer reload. With the archived reference the runner also checks original media hashes and unchanged original renderer inputs. Save the JSON even if a later arm fails. Compare process-tree RSS peaks and post-disposal block peaks between arms before promoting.

The budget charges logical RGBA bytes for reusable surfaces. Display canvases, in-flight media, active draw surfaces and browser/driver allocation overhead remain outside that counter. The report records sampled RSS separately. Candidate execution and RSS behavior still need Electron verification.

The renderer and main bundles build locally. Workspace check and lint passed, with three existing warnings in `apps/web/src/projects/edits.ts`. Runtime and reconciler suites passed 25 and 6 tests. The full workspace test stalled at the CLI Vitest startup and was interrupted. The worker did not launch Electron.

## Final gate and rollback

**HOLD** after two rounds on the dirty graph at `c04e3806d82163461129bb76059016d69296dbc0`. Round one failed in the bounded LRU fixture because its OffscreenCanvas had no context before bitmap transfer. Round two initialized the context and passed exact fixture and RGBA parity across the disabled, bounded and oversized arms at 12 and 96 cycles. Both comparisons also matched the original archived renderer samples. The sustained run failed the process-tree RSS gate.

| Run | Policy | Wall (ms) | Frame p95 (ms) | Peak cache (bytes) | Peak process-tree RSS (KiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| Baseline, 12 | Original | 1199.81 | 16.80 | 198144000 | 552320 |
| Candidate, 12 | Disabled | 996.92 | 19.20 | 198144000 | 582768 |
| Candidate, 12 | Bounded | 1315.17 | 19.20 | 128102400 | 550736 |
| Candidate, 12 | Oversized | 1299.93 | 19.70 | 0 | 609136 |
| Candidate, 96 | Disabled | 5678.29 | 18.70 | 198144000 | 660656 |
| Candidate, 96 | Bounded | 8097.48 | 19.00 | 128102400 | 1404096 |
| Candidate, 96 | Oversized | 8422.71 | 20.10 | 0 | 1780944 |

In the 96-cycle run, post-disposal four-cycle block peak RSS rose from 514736 to 656944 KiB for disabled, 469584 to 1354528 KiB for bounded, and 461408 to 1720528 KiB for oversized. The candidate's logical cache bytes returned to zero at disposal in both budgeted arms. The measured RSS growth remains unexplained.

The experiment was rolled back, including its implementation, two tests and live harness. The patch includes all six new files and the seven modified runtime files. To reproduce, use the same HEAD and original dirty inputs, as pinned in the archived reports. Run from the repository root on the Electron host and reverse the patch afterward.

```sh
archive=docs/rust-migration/evidence/m206
baseline=$(mktemp)
gzip -dc "$archive/m206-base.json.gz" > "$baseline"
git apply --check "$archive/experiment.patch"
git apply "$archive/experiment.patch"
node scripts/benchmarks/m206.mjs --compare "$baseline" > /tmp/m206-candidate.json
M206_CYCLES=96 node scripts/benchmarks/m206.mjs --compare "$baseline" > /tmp/m206-candidate-96.json
git apply --reverse "$archive/experiment.patch"
rm "$baseline"
```

The manager reported passing `npm run check`, `npm run lint` with three warnings, and `npm test`. The rollback verification used `git apply --check` and `git diff --check`.

[Original baseline](m206-base.json.gz) · [12-cycle results](m206-candidate.json.gz) · [96-cycle results](m206-candidate-96.json.gz) · [Sanitized first failure](first-failure.txt) · [Experiment patch](experiment.patch)
