# M6.01–03 edit, reload and capture replay

Baseline `c04e3806d82163461129bb76059016d69296dbc0`. The Node data records the lockfile, bundled input and fixture hashes, process versions and host details. Every edit uses a generated fixture in a disposable directory.

## Reproduce locally

Apply the archived patches as described under [Final gate and replay](#final-gate-and-replay) before running the harness commands below.

```sh
profile_dir=$(mktemp -d)
node scripts/benchmarks/m601.mjs profile "$profile_dir" > "$profile_dir/node-spans.json"
node scripts/benchmarks/m601.mjs build > /tmp/m601-build.json
```

The Node harness uses production resolve, write and compile functions with a minimal Electron app stub. Each fixture gets one first edit, three warmups and ten recorded edits. The timed path includes a second compile from disk and independent TSX reread. The CPU profile covers the whole Node process, including initial compiles, warmups, module loading and GC.

## Manager replay on a local Electron host

```sh
node scripts/benchmarks/m601.mjs smoke > /tmp/m601-smoke.json
node scripts/benchmarks/m601.mjs compare c04e3806d82163461129bb76059016d69296dbc0 > /tmp/m601-pairs.ndjson
```

Run `smoke` first to verify the renderer and capture oracles. Run `compare` once a local candidate exists in the two owned production files. The launcher pins their baseline bytes from the given commit and checks that both bundles share the rest of the inputs. Use the same dependency installation for both arms. The 10 pairs alternate launch order. Each launch has a fresh Electron profile and runs the first edit, three warmups and one measured edit per fixture. The initial resolve, compile and preview mount are setup. Timed wall starts with the edit and ends after the decoded frame checks and TSX reread. At ten measurements per arm, nearest-rank p95 is the largest measurement. RSS sums simultaneous process-tree snapshots with a nominal 25 ms sample interval. The observer process is excluded. The launcher emits each completed pair before evaluating the performance gate.

The preview reloads in its existing world with the camera set to identity for the fixture. Actual `createCapture` uses desktop IPC for a second production compile and mounts a separate world. Each arm checks the expected green foreground rectangle at its interior pixel (1888, 48) and compares SHA-256 of all decoded RGBA bytes against the corresponding baseline preview and capture hashes. An untimed regression check changes the rectangle to blue on disk after preview and checks the capture reads the change while the preview hash stays identical. The input includes the corpus comments and expressions. The desktop compile tests cover exact TSX across a Solid loop, deleted dependency recovery, malformed text and newly discovered unstamped files.

## Recorded evidence

| Flat fixture | Write p50 | Changed compile p50 | Second disk compile p50 | Node wall p50 |
| --- | ---: | ---: | ---: | ---: |
| 512 | 47.0 ms | 85.8 ms | 85.6 ms | 222.7 ms |
| 1000 | 89.8 ms | 189.3 ms | 178.0 ms | 453.4 ms |

- [Node spans](node-spans.json), SHA-256 `be18fd32a4058102f969ff8d69b1db092663d43e8d6528cc7fee85d46c24864a`.
- [Compressed V8 CPU profile](node.cpuprofile.gz), SHA-256 `057e374dae153f2b082cb11357b8fdd705352c5c9660d4cd534bd0a351774ad7`. Decompress before opening in a CPU profile viewer.

Of 11,431 profile samples, 1,768 were in the `stampFile` subtree and 1,269 were in the `applyEdits` subtrees. These are inclusive counts from the original baseline Node run.

## Foreground probe and stamp candidate

The manager's first smoke returned RGBA [22, 22, 22, 255], the realtime stage background. The preview camera defaults to 0.3× with an offset of (85, 150), which places the original top-right sample outside the scene. The capture world already resets its camera. The corrected smoke checks the authored foreground rectangle separately in preview, capture and capture after a disk edit. The corrected oracle passed in both paired trials.

The candidate skips the JSX stamp traversal when the exact text and source path match a previous traversal that found nothing to stamp. It still reads and validates the file and scans the directory on every compile. The cache holds up to 16 entries of at most 128 Ki UTF-16 code units each. The write, compile transform, custom plugin and watcher paths use their existing logic.

With the revised fixture, the Node profile command above ran first with baseline `edit.ts` and then with the local candidate. The input manifests matched apart from `edit.ts`, and all recorded source and TSX hashes matched. The candidate ran alongside build and workspace checks, so these are diagnostic samples and do not qualify as a paired latency trial.

| Flat fixture | Wall p50 baseline → candidate | Second disk compile p50 baseline → candidate |
| --- | ---: | ---: |
| 512 | 227.4 → 234.5 ms | 84.8 → 68.7 ms |
| 1000 | 494.5 → 441.5 ms | 184.5 → 157.2 ms |

Inclusive `stampFile` samples fell from 1,762 of 12,039 to 1,312 of 11,875. [Baseline spans](probe-baseline-spans.json), [baseline profile](probe-baseline.cpuprofile.gz), [candidate spans](probe-candidate-spans.json), [candidate profile](probe-candidate.cpuprofile.gz).

The revised build, seven focused compile and edit tests, workspace check, lint and diff check passed. The wider run repeated ten watcher timeouts waiting for file notifications. The manager's prior focused suite passed 20 tests on the host. The final manager verification is recorded below.

## Worker verification

`build`, the Node profile, `npm run check`, `npm run lint` and `git diff --check` passed. Lint reported three existing unused-variable warnings. The targeted desktop run passed all six compile and write tests, plus four watcher tests. Ten watcher integration cases timed out waiting for file events in the sandbox. These worker checks preceded the manager’s Electron trials.

The full `npm test` run was stopped after stalling in CLI setup. A single-case rerun confirmed `EPERM` when the test's TCP fixture tried to listen.

## Round two candidate

Round one passed parity and missed the 20% wall gate in both fixtures. Across all ten measured Electron pairs in `.squad/plans/m601-1.ndjson`, the median wall fell from 258.4 to 242.1 ms at 512 nodes and from 515.8 to 469.7 ms at 1000 nodes. The second disk compile fell from 64.9 to 48.9 ms and from 128.7 to 93.0 ms, respectively. The changed compile was nearly flat at 66.6 to 67.4 ms and 125.2 to 121.8 ms. [Preserved round-one patch](round-one.patch).

Round two checks the same bounded cache after reading each current file and before creating its stamp-only source tree. The cached result depends on the file's syntax and composition IDs. Changed bytes and new paths still go through syntax validation and stamping. Edits still load fresh trees, and both compiles still resolve dependencies and run project Babel plugins as before. The Electron harness and performance gate are unchanged. The manager ran this candidate in the final paired replay below.

## Final gate and replay

**HOLD** after two controlled trials from HEAD `c04e3806d82163461129bb76059016d69296dbc0`. Each round completed ten alternating pairs with separate cold edits and three warmups per workload in each launch. Exact TSX and separately decoded preview and capture RGBA hashes matched across arms, including the disk-change capture. All four workload comparisons met the p95 and sampled RSS limits and missed the required 20% median wall improvement. Round two's 1000-node median wall rose by 0.7%. Its median changed compile rose from 125.11 to 167.19 ms, while its independent capture compile fell from 125.82 to 89.33 ms. [Per-arm wall and RSS](../../BENCHMARKS.md#m601-final-electron-pairs).

| Archive | SHA-256 |
| --- | --- |
| [Round 1 pairs](m601-1.ndjson.gz) | `f84c470410368cd236fcf3151d5572fcf2109c11372b89d091b0254fa6822224` |
| [Round 2 pairs](m601-2.ndjson.gz) | `fb3cda3d9f7a3fcff4be22d0762e6db990c6ed67752ae66892f70126d44163ed` |
| [Shared harness](harness.patch) | `7a2d351b00ee93c61d7b4a4a9b16d5eaa7819119732d8b5cf3362dc71da04d6e` |
| [Round 1 code and tests](round-one.patch) | `6a9cc79cde6b764925633abb83674c18424278e1eccaf0ed87d274cd510e1295` |
| [Round 2 code and tests](round-two.patch) | `e8b4d55ac900fb859df078812f10d529d560b73a5e50a08d6320e0e8d5569f7b` |

The NDJSON already uses repository-relative input paths. Both compressed streams passed integrity checks and decompressed byte-for-byte to the originals after screening for host-specific absolute paths. The per-arm summaries and parity checks were independently verified from the raw rows.

From a disposable checkout at the recorded HEAD with the recorded dependency inputs installed locally, point `evidence` at the absolute path to this archive directory. Set `round` to `one` or `two` and start from original sources for each round.

```sh
git apply "$evidence/harness.patch" "$evidence/round-$round.patch"
node scripts/benchmarks/m601.mjs build
npm -w @diffusionstudio/desktop test -- src/projects.compile.test.ts src/projects.watch.test.ts src/edit.test.ts
node scripts/benchmarks/m601.mjs smoke
node scripts/benchmarks/m601.mjs compare c04e3806d82163461129bb76059016d69296dbc0
```

Compare the build manifest's lockfile, inputs and bundles against the first decompressed NDJSON row. Both builds matched all recorded hashes locally before rollback, and both patch combinations pass `git apply --check` against restored sources. Run smoke and compare on a local Electron host. The archived reports are from the original trials. A comparison exits 1 when a workload misses the performance gate.

The manager reported 22 focused desktop tests and `npm test` passing. The archive worker ran `git diff --check` and restored all owned desktop paths to their original bytes and removed the four live harness files. The independent task queue is exhausted. M8 requires stable M3 and M5.
