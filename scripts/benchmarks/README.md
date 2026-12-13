# Oxide M1.5 verification

Run from the repository root on macOS or Linux with Node.js 24 or later, npm,
and Rust 1.99.0 installed via rustup. The Electron check requires a graphical
session and 1080p AVC encoding support. Install dependencies and the matching
Electron binary before running offline. A populated npm and Electron cache
allows the install to run offline too.

```sh
npm ci
npm test
npm run check
node scripts/rust/m3/stream-test.mjs --long
node scripts/benchmarks/oxide-local.mjs
(cd rust && cargo test --locked --offline)
```

The stream tests compare Rust PCM WAV results with the TypeScript sampler. The
Oxide benchmark checks waveform parity and validates an MP4 exported by
Electron from a synthetic project. It uses a temporary Electron profile and
Rust build directory and removes both on exit.
