# Reproduce M2 evidence

Run from the repository root on the recorded macOS arm64 release setup with installed workspace dependencies and an Electron-capable session. Use an isolated copy of the working graph identified by the archived HEAD, input blobs and bundle hashes. The M2 freeze includes the post-M1.5 reconciler blob `0287cdb2672a01c1d14d9ef9e0236ec543c78cac`. Preserve dirty inputs and the historical pin checks. Use a disposable output directory.

```sh
out=$(mktemp -d)
archive=docs/rust-migration
node --test tests/parity/m2-contract.test.mjs tests/performance/m2-fixture.test.mjs
node_modules/.bin/vitest run --no-cache tests/performance/m2-audio-worker.test.mjs
node_modules/.bin/vitest run --no-cache packages/runtime/src/systems/transform.test.ts packages/runtime/src/systems/motion.test.ts
node scripts/benchmarks/replay.mjs > "$out/m2-pre-replay.json"
node scripts/benchmarks/m2.mjs --baseline --smoke --build-only
node scripts/benchmarks/m2.mjs --baseline --smoke > "$out/smoke.json"
printf '{}\n' > "$out/empty.json"
node scripts/benchmarks/m2.mjs --compare --smoke --reference "$out/smoke.json" --overrides "$out/empty.json" > "$out/m2-oracle-aa.json"
node scripts/benchmarks/m2.mjs --baseline > "$out/m2-baseline.json" 2> "$out/m2-baseline.txt"
node scripts/benchmarks/m2.mjs --profile --reference "$out/m2-baseline.json" > "$out/m2-oracle-profile.json" 2> "$out/m2-oracle-profile.txt"
node scripts/benchmarks/m2-flame.mjs "$out/m2-oracle-profile.json" mixed-1000 > "$out/m2-oracle-flame.svg"
```

Take the baseline and profile with the pre-edit pointer. The archived freeze is byte-identical to the local `m2-oracle-baseline.json` and differs from the exploratory local `m2-baseline.json`. The A/A used the three-scenario smoke matrix. For each comparison start from the same frozen graph and apply the corresponding archived pointer patch in its own copy. Use the archived reference to validate the reconstruction. The baseline runs in the comparison are reconstructed from HEAD only for the explicitly allowed pointer path. The launcher validates rebuilt baseline bundles.

```sh
# First candidate, in its own copy
git apply "$archive/m2-first.patch"
node scripts/benchmarks/m2.mjs --compare --reference "$archive/m2-baseline.json" --overrides "$archive/m2-first.json" > "$out/m2-oracle-compare.json" 2> "$out/m2-oracle-compare.txt"

# Final candidate, in a separate copy of the freeze
git apply "$archive/m2-second.patch"
node scripts/benchmarks/m2.mjs --compare --reference "$archive/m2-baseline.json" --overrides "$archive/m2-overrides.json" > "$out/m2-second.json" 2> "$out/m2-second.txt"
node scripts/benchmarks/m2-lifecycle.mjs --baseline --reference "$archive/m2-baseline.json" --output "$out/m2-extended-baseline.json" > "$out/m2-extended-baseline.txt" 2>&1
node scripts/benchmarks/m2-lifecycle.mjs --reference "$archive/m2-baseline.json" --output "$out/m2-extended-candidate.json" > "$out/m2-extended-candidate.txt" 2>&1
```

Both extended lifecycle invocations returned 1 after writing evidence. They use the 350-cycle launcher source pinned in their JSON. The shorter historical [35-cycle](m2-lifecycle.json) and [70-cycle baseline](m2-life-baseline.json) and [70-cycle candidate](m2-life-candidate.json) used earlier launcher inputs recorded in those JSON files. Their archived logs preserve the same initial failure.

Early smoke attempts with the baseline command found unstable image/state checkpoints, an absent bounds value and an offline file-load failure during harness setup. A profile attempt on the empty smoke output failed JSON parsing. Later CPU/heap probe runs hit target closure and `HeapProfiler.stopSampling` timeouts. The final runner uses deterministic checkpoints, software readback, bounded heap snapshots and GC tracing as documented in the [oracle runbook](m2-oracle.md). The historical logs record results from earlier harness versions. [Image mismatch](m2-smoke.txt) · [Bounds error](m2-smoke2.txt) · [State mismatch](m2-smoke3.txt) · [File-load failure](m2-smoke4.txt) · [Empty JSON](m2-smoke4-profile.txt) · [Target closure](m2-smoke6-profile.txt) · [Sampling timeout](m2-smoke9-profile.txt).

## Pinned M1.5 regression

Run the original commands against the historical graph, with M1.5 candidate reconciler bytes and the unchanged original pins. Each result directory contains its own copies of the original input JSON files. The archived reports correspond to the pre-edit regression, intermediate after-run and isolated rerun. Preserve their separate samples when assessing timing variance.

```sh
run="$out/m2-isolated"
mkdir -p "$run"
cp "$archive/m15-baseline.json" "$archive/replay.json" "$run/"
node scripts/benchmarks/mount-parity.mjs > "$run/m15-lifecycle.json" 2> "$run/parity.txt"
node scripts/benchmarks/replay.mjs --mount-gate > "$run/m15-gate.json" 2> "$run/gate.txt"
node scripts/benchmarks/replay.mjs --mount-reload > "$run/m15-gate-reload.json" 2> "$run/reload.txt"
node scripts/benchmarks/replay.mjs --mount-scale 2000 > "$run/m15-gate-2000.json" 2> "$run/2000.txt"
node scripts/benchmarks/replay.mjs --mount-scale 5000 > "$run/m15-gate-5000.json" 2> "$run/5000.txt"
node scripts/benchmarks/replay.mjs > "$run/m15-gate-default.json" 2> "$run/default.txt"
node scripts/benchmarks/mount-gate-report.mjs "$run" 2000 5000 > "$run/report.txt"
```

Recompute the three archived reports directly with `node scripts/benchmarks/mount-gate-report.mjs docs/rust-migration/m2-isolated 2000 5000`, changing the directory to `m2-regression` or `m2-after` for the other runs.

## Workspace and offline smoke

Use the existing Rust toolchain and local Playwright CLI on PATH. Chrome smoke reads the production web dist. The Electron smoke reads the relative-base web build in an isolated BrowserWindow. Run on a disposable build and browser profile.

```sh
(cd rust && cargo fmt --all -- --check && cargo clippy --workspace --all-targets --all-features --locked -- -D warnings && cargo test --workspace --locked)
npm run rust:build:wasm
npm run rust:test:parity
npm run check
npm run lint
npm test
npm run build
npm run build:desktop
node scripts/benchmarks/m2-chrome.mjs --output "$out/m2-chrome.json"
npm run build --workspace=@diffusionstudio/web -- --base=./ --outDir="$out/m2-web"
node_modules/.bin/electron scripts/rust/smoke.cjs "$out/m2-web/index.html"
git diff --check
```

[Check](m2-check.txt) · [Lint](m2-lint.txt) · [Workspace tests](m2-test.txt) · [Web build](m2-build.txt) · [Desktop build](m2-build-desktop.txt) · [Relative-base build](m2-relative.txt) · [Rust](m2-rust.txt).

Verify the archived bytes with `(cd docs/rust-migration && shasum -a 256 -c m2-sha256.txt)`. Artifacts preserve raw values and ordering. Local repository path prefixes in diagnostic stacks, profile URLs and build logs are replaced with `<repo>`. The [original hash list](m2-original-sha256.txt) records the source digests for files with that substitution. All evidence files are regular files.
