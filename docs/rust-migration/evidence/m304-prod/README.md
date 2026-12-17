# M3.04-prod checkpoint

**HOLD.** Local baseline HEAD is `c04e3806d82163461129bb76059016d69296dbc0` with pre-existing dirty changes. The same dirty source graph runs in both benchmark arms. The harness records the source, binary and fixture SHA-256 hashes and the Electron version. The benchmark uses the actual preload, main-side IPC handler, DAPI waveform handler, runtime peak reduction and PNG renderer. Only the fixture asset resolver, asset file lookup and unrelated store/kernel setup are replaced. Electron was not launched in the worker sandbox.

The minimum is 60 seconds at the WAV header's sample rate. Eligibility requires canonical RIFF PCM16LE, one or two channels, 8–192 kHz and a file of at most 1 GiB. The main process admits one sender-bound job, one sequential chunk in flight, up to 64 KiB per chunk, and a 30-second job deadline. Replies are bounded to 65,536 peak bytes. The worker executable is fixed to the checkout's release binary in unpackaged desktop. It receives a cleared environment and File bytes over stdin. The existing TypeScript path handles short and unsupported inputs, missing or failed workers, and disabled runs.

## Controlled Electron trials

[Round 1 raw JSON](audio-trial-1.json.gz) and [round 1 patch](candidate.patch). The 15-minute Rust workflow median was 696.85 ms versus 491.75 ms for TS. Peak process-tree RSS was 689,664 KiB versus 559,616 KiB. The minute cold pair lacked recognized worker RSS, so the harness stopped before collecting its warmups, measured pairs or short control.

Round 2 replaces per-chunk Blob slicing and allocation with sequential byte-stream reads into a reusable 64 KiB buffer. Each IPC request still waits for the previous write and stays within the existing bounds. The harness uses the spawned PID to identify the worker and requests an immediate process-tree sample on the spawn event alongside periodic sampling. Sampling never holds the worker open. Missing positive worker RSS fails the gate for that input, and the harness continues collecting pairs through the short control.

[Round 2 raw JSON](audio-trial-2.json.gz) and [round 2 patch](candidate-round-2.patch). Round 2 completed both eligible lengths, the fractional range case and the two-second TS control. Eligible pairs served Rust in the candidate arm and matched TS peak and PNG hashes and silence intervals. The 60-second case cleared its measured gate. The 15-minute case improved workflow median by 39.8% but raised peak sampled process-tree RSS by 9.5%, to 628,496 KiB from 574,128 KiB. Both rounds therefore remain HOLD.

The reports were inspected for unsafe data and compressed byte for byte. They contain synthetic fixture and output hashes, sampled process IDs, timings and RSS, version strings, host characteristics and repository-relative source paths. Both report the same release worker SHA-256, `00ac0c0d24866d546cc868af1002615f81b30c5799ff4204cd1e2db2f82c2648`.

| Raw JSON | SHA-256 before compression |
| --- | --- |
| Round 1 | `8f6798e5b33ba44265737e32f1753167f2547aa5cc6616a4cf012d9fad8efe43` |
| Round 2 | `2c58bb6568d66f578fdbec394dbd7d166002a2a90eca2f9177c8f1ca8b9a2dd8` |

Trial 1 starts TS first and trial 2 starts Rust first. Review round 1 before round 2. If a reproducible failure warrants a correction, record the cause and rebuild and snapshot the revised candidate before round 2. Each trial runs fresh Electron startup and a cold pair per input, then three warmup pairs and ten measured alternating pairs for each eligible length. A fractionally cropped 15-minute case checks range parity. The two-second control must serve TS in both arms. Each candidate sample must serve Rust for eligible files, match exact peak and PNG hashes and silence intervals, and include the worker in the sampled process tree. Sampled RSS is summed across Electron and its descendants at every sampling point, including the worker. The periodic sampler waits 10 ms between completed /bin/ps calls. Peaks between samples can be missed, and summed RSS can count shared pages in multiple processes. The Round 2 PID check confirms a positive worker RSS observation per eligible pair. The reported peak is the maximum summed RSS across the ten measured pairs, with cold, warmup and cropped samples retained separately.

Require sampled peak RSS no higher than TS, at least 20% median adapter latency or peak RSS improvement, at least 10% median workflow improvement, and at most 5% regression at p95. Adapter time covers the DAPI entry through availability of peaks. Workflow time covers the DAPI entry through PNG and silences; the extra hash work is outside the renderer timing. Keep HOLD if correctness, release compatibility, or a performance measurement is missing. Ten measurements give a nearest-rank p95 and p99 equal to the maximum. Inspect raw results before drawing a conclusion about tails.

## Rollback and replay

Unset `ORBITAL_WAVEFORM_BYTES` or set it to `off` and restart to disable at launch. Unpackaged `shadow` sends eligible files to the worker while serving TS. Unpackaged `serve` enables Rust results with TS fallback and supplies the benchmark candidate.

The live edits were reversed after a successful reverse check. Existing source files matched the saved preimages byte for byte afterward, and the original untracked file set was preserved. Each patch is standalone. Both were replayed from the saved source preimages and checked against all 55 recorded source hashes before reversing them in the verification directory.

Run from the original dirty baseline at the HEAD above on a local macOS Electron host with the matching dependencies. A clean checkout of HEAD alone lacks the baseline changes. Replace the conditions with the actual conditions at replay time. The manager trials used Electron 43.1.1 on Apple M5 Pro arm64, macOS kernel release 27.3.0, AC, default Electron GPU settings and a shared desktop with uncontrolled background activity.

```sh
evidence=docs/rust-migration/evidence/m304-prod
export ORBITAL_BENCH_CONDITIONS='AC, pmset reports no thermal or performance warnings, shared macOS desktop, default Electron GPU settings, background activity uncontrolled'

git apply --check "$evidence/candidate.patch" &&
  git apply "$evidence/candidate.patch"
RUSTUP_NO_UPDATE_CHECK=1 CARGO_NET_OFFLINE=true rustup run 1.99.0 cargo build --manifest-path rust/Cargo.toml --release --locked -p orbital-worker --bin stream-wav
node scripts/rust/m3/waveform-bench.mjs 1 > "${TMPDIR:-/tmp}/m304-replay-trial-1.json"
git apply --reverse --check "$evidence/candidate.patch" &&
  git apply --reverse "$evidence/candidate.patch"

git apply --check "$evidence/candidate-round-2.patch" &&
  git apply "$evidence/candidate-round-2.patch"
RUSTUP_NO_UPDATE_CHECK=1 CARGO_NET_OFFLINE=true rustup run 1.99.0 cargo build --manifest-path rust/Cargo.toml --release --locked -p orbital-worker --bin stream-wav
node scripts/rust/m3/waveform-bench.mjs 2 > "${TMPDIR:-/tmp}/m304-replay-trial-2.json"
git apply --reverse --check "$evidence/candidate-round-2.patch" &&
  git apply --reverse "$evidence/candidate-round-2.patch"
```

Round 1 can exit with the recorded missing-worker-RSS assertion. Inspect each report and command result before moving on. Round 2 records the measured failure in `meetsMeasuredGates`; the process exit code alone is insufficient.

## Local verification

The desktop and web focused IPC tests, new byte oracle, legacy fd3 stream tests, Rust workspace format, Clippy and locked tests passed. The TypeScript workspace check and lint passed. Workspace lint reported three existing unused-variable warnings in `apps/web/src/projects/edits.ts`. The benchmark bundle preflight also passed.

Focused test counts were 8 desktop IPC, 9 web waveform, 10 runtime transcode, 2 byte protocol and 9 legacy streaming. The root `npm test` run stalled in the CLI workspace before reporting a result and was interrupted. The focused suites completed independently.

Round 2 passed 10 web waveform tests, 8 desktop IPC tests, 2 byte-protocol tests, the web type check and the Electron bundle preflight without launching Electron.

The manager subsequently reported that root `npm test` passed for round 1. The closeout verified both patch replays, byte-for-byte rollback, archive integrity and `git diff --check`.
