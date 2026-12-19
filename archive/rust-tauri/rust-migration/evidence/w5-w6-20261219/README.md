# W5 protocol and W6 PCM replay

- Source base `906a71f9011b495fe1c1122442c7cc6c5c06e494`. The replay copied the current Rust workspace, M3 harnesses, TypeScript oracle files and npm lockfile into a disposable directory. The raw report records source and executable hashes. Local dependencies were reused.
- Platform macOS arm64. Raw timings, toolchain, fixture hashes and runtime versions are in [pcm-report.json](pcm-report.json).
- Tests `cargo test --manifest-path rust/Cargo.toml --workspace --locked` passed. `node scripts/rust/m3/test.mjs` passed 9/9, including framing, bounds, deadline, cancellation, crash recovery and stale replies. `node scripts/rust/m3/stream-test.mjs --long` passed 10/10, including the 15-minute PCM16LE oracle.
- Benchmark `node scripts/rust/m3/stream-test.mjs --bench` passed exact waveform and silence parity for every pair. Median short latency was 1.683 ms native and 0.663 ms TypeScript across 20 pairs. Median 15-minute latency was 12.387 ms native and 554.299 ms TypeScript across three pairs. These operation measurements exclude real desktop IPC and process-tree RSS.
- W5 passes at the worker contract boundary. W6 promotion stays gated on the desktop workflow and memory budget. The existing TypeScript route remains the production baseline. No production route changed, so a rollback exercise was unnecessary.
