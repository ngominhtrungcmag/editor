# M2.05 residual retention

HOLD on `c04e3806d82163461129bb76059016d69296dbc0` with the preexisting working graph. The pinned retention build succeeded. Its bundled input hashes differ from the archived patched-Koota run only at `packages/runtime/src/media/transcode.ts`, with all emitted retention bundle hashes identical. The build report preserves the pointer and reconciler pins and the historical input and bundle mismatches.

```sh
out=$(mktemp -d)
node scripts/benchmarks/m2-retain-test.mjs --self-test
node scripts/benchmarks/m2-retain-test.mjs --build-only --output "$out/pins"
node scripts/benchmarks/m2.mjs --compare --build-only --reference docs/rust-migration/m2-baseline.json --overrides docs/rust-migration/m2-overrides.json
node scripts/benchmarks/m2.mjs --baseline --smoke --build-only
node scripts/benchmarks/m2-retain-test.mjs --smoke --output "$out/retain-smoke"
ELECTRON_ENABLE_LOGGING=1 node scripts/benchmarks/m2-retain-test.mjs --output "$out/full"
```

The historical comparison exits 1 at the HEAD pin (`70204ee674e6110e811f9e8369691f08cd60a622` expected). Current baseline preflight exits 1 at the production source pin for the existing dirty `transcode.ts`. Current A/A, owner override generation, and the full historical release replay require those preconditions. Both retention attempts exit 1 on child SIGABRT at the first cold run. macOS crash summaries show `___RegisterApplication_block_invoke` → `_RegisterApplication` → AppKit initialization on the crashing stack when read from the abort outward. The JSON reports record elapsed time to failure. There are no fresh fixture, workflow, heap or RSS samples.

[Archived controls](archived-controls.json) extracts both pointer arms from the [patched-Koota raw report](../oxide-gates-20261213/m2-candidate.json.gz). It records per-phase heap and process working sets, elapsed run times, and the archived workflow percentiles and individual early measurements. RSS maxima are over recorded samples. Cycle-35 full diagnostics fall from 741,440 and 733,692 bytes at disposal to 144,116 and 140,132 bytes after world destruction. Those values include the combined effects of teardown and later collection. Shallow InstructionStream growth and sampled shortest paths through the harness global context do not establish dominator ownership. No owner delta was justified or applied. The archived data is diagnostic context for the current attempt.

The retention self-test passed. The M2 contract and fixture tests passed (5), as did the Vitest run for the M2 audio-worker, transform and motion filters (72). `npm run check` passed. `npm run lint` passed with three unused-variable warnings in `apps/web/src/projects/edits.ts`. `npm test` was interrupted after stalling at the CLI workspace, which starts local listener fixtures. Full workspace test status remains unverified. `git diff --check` passed.

## Manager replication

```sh
node scripts/benchmarks/m2-retain-test.mjs --output .squad/plans/m205-manager-full
node scripts/benchmarks/m2-retain-test.mjs --smoke --output .squad/plans/m205-manager-smoke
```

The earlier Electron aborts above describe the worker attempts. The manager smoke finished four runs with `SMOKE_PASS` (raw SHA-256 `d49597aad9d91cb83a9985bcee7125c5fa399d9d9bb90e287439329523bad206`). The full run completed all 82 children at `c04e3806d82163461129bb76059016d69296dbc0` and reported `HOLD` (harness exit 1 for the failed heap gate). The [compressed full raw report](manager-full.raw.json.gz) expands to the original `raw.json`, SHA-256 `bb72b806f5bbf9f3cf381b109ac84f585d54aaa9a14e1d4e9b0efada93d1e60e`.

Compared against the archived patched-Koota report using pointer arm, kind, cycles, pair, probe and control as the key. There were no duplicate, missing or extra keys. Every key matched on `paritySha256`, full edits including undo and redo where recorded, and each fixture's source and emitted code SHA-256. The pointer and reconciler pins, retention bundle hashes and Electron binary hash match the archive. The recorded input difference is `transcode.ts`.

Verified the SHA-256 of all 94 full-run snapshot files against their raw metadata before cleanup. The compressed report retains the snapshot paths, hashes and analyses. The snapshot files were scratch outputs and are excluded from the archive.

All 58 unprofiled early heap samples exceed 524,288 bytes again. The cycle-35 full diagnostics drop from 738,168 / 733,920 bytes at disposal to 144,600 / 140,344 bytes after world destruction. This combines teardown and later collection, leaving causal ownership unresolved. The [benchmark summary](../../BENCHMARKS.md#m205-residual-retention-follow-up) records wall and workflow p95 and checkpoint RSS. Release replay remains unavailable under the recorded source and HEAD pin failures.
