# Build and verification

Use Node 24.24 with npm and rustup on PATH. The browser-only build uses `npm run build:web_v1` and needs no Rust. For the optional pilot from the repository root run

```sh
npm ci
(cd rust && cargo fmt --all -- --check && cargo clippy --workspace --all-targets --all-features --locked -- -D warnings && cargo test --workspace --locked)
rustup run 1.99.0 cargo install wasm-bindgen-cli --version 0.2.117 --locked
npm run rust:test:parity
npm run build:web_v1
npm run --silent rust:bench > /tmp/math.json
```

Use rustup shims for cargo in rust/. The toolchain file requests wasm32-unknown-unknown. The parity command builds both the normal and instrumented artifacts. To build only the editor module run `npm run rust:build:wasm` before Vite. Normal Wasm 33,273 bytes, SHA-256 c00cb33ad8d9389000f442fca763bd7f6093c5b5bfbc6cdfada88f04c1495ea4 reproduced from an isolated git archive plus the working changes and npm ci. Generated loaders, bindings and target files are disposable.

| Target | Evidence |
|---|---|
|macOS arm64|Rust 1.99.0, wasm-bindgen 0.2.117. Native and Wasm probe 1,011 inputs, both Wasm builds checked against TS batches. Node 26.15, parity also checked with Node 24.|
|Chrome 158.0.8127.108|Headless, intercepted local assets without network. Vite dev transform of bridge in isolation and production web app reported active and verified. No full dev HMR test.|
|Electron 43.1.1|Vite desktop build and unsigned Forge app resources loaded offline in a hidden isolated BrowserWindow. No production user profile, main process, signing or installer test. Node 26 Forge stopped during extraction without producing a package. Node 24.24 Forge succeeded.|
|Windows, Linux, Intel Mac, other browsers|NOT RUN. Hosted CI NOT RUN. No GPU, codec, long-form drift, full UI edit/undo or paid AI acceptance claimed.|

MPL-2.0 for original code. No added npm runtime dependency outside this workspace. Rust core uses std only and forbids unsafe Rust. Binding crate uses wasm-bindgen (MIT/Apache-2.0), with generated glue and locked transitive dependencies. No distribution approval. Review transitive notices and signing before release. Upstream sync should recheck oracle digest, ABI and startup import. No upstream merge performed.

## M2 local compatibility

Release comparisons matched TSX edits, undo/redo and fresh-world source reopen, IDs and ordering, matrix and visibility state, pixels and audio bytes. Extended lifecycle exercised a keyframe edit and two-project switching on Electron 43.1.1. The run fails its initial retained-heap check on both arms. Chrome 158.0.8127.108 and the Electron offline web renderer passed the M1 opt-in smoke with blocking and rollback. This M2 verification covers local macOS arm64. [Integration results](m2-results.md#integration-and-gates).

## M3 and M4 local compatibility

M3 covered bounded mono and stereo PCM16LE WAV on macOS arm64 with Node 26.15.0 and Mediabunny 1.50.6. Production seconds-based ranges stay in TypeScript. FFmpeg served as a local comparison for generated WAV. Broader codec support, packaged platform smoke, signing and redistribution remain open. [Media compatibility and backend spike](m3-pilot.md).

M4 passed the offline Canvas goldens and real device-loss fallback on Electron 43.1.1, Chromium 150 and an Apple Metal 3 hardware adapter. Both benchmark arms use static equivalents of Koota 0.6.6 column accessors under the pilot CSP. Other platforms and preview/export parity remain open. [Renderer coverage and reproduction](m4-pilot.md).

## December 13 pilot compatibility

The fixture-only Electron harness uses a fixed release worker, private stdio, a fixture registry and operation allowlist. Tests exercise rejection of executable and release-directory symlinks, project switching, stale replies, overlap and one-shot fallback. The startup regression test covers entry evaluation completing before Electron readiness and JSON flushing before exit. The desktop run used the isolated renderer with the harness CSP and context isolation. Production DAPI/MCP/CLI, project paths, asset manifests, credentials, provider routing and billing stay on their existing paths. Workspace-wide contract verification awaits the manager. [BYOK architecture](../byok/ARCHITECTURE.md) · [BYOK security](../byok/SECURITY.md) · [Desktop evidence](evidence/oxide-20261213/m3-adapter.json).

The codec spike inventories a GPL-enabled local FFmpeg 9.1 executable and direct libraries. GStreamer was unavailable. Shipping a codec sidecar or native worker still requires exact operation parity, dependency notices, platform packaging, provenance and signing. The local results cover macOS arm64. Windows, Linux, Intel Mac and packaged production smoke were outside this round. [Codec evidence](evidence/oxide-20261213/m3-probe.json).

The text pilot uses the repository's SIL OFL 1.1 Inter fonts. CJK and color emoji depend on host fallback. The canonical paint and performance reruns used Electron 43.1.1 and Apple Metal 3 on macOS arm64. SceneIR v1 used WebGPU for four 960×540 solid workloads and whole-scene Canvas for 18 workloads, including every tested 1080p and 4K case. Production interaction, video export, other adapters and VRAM budgets remain open. [Text evidence](evidence/oxide-20261213/m4-text.json) · [Paint evidence](evidence/oxide-20261213/m4-paint2.json) · [Performance evidence](evidence/oxide-20261213/m4-perf2.json.gz).

## December 13 gate follow-up compatibility

The measured desktop environment was macOS arm64, Darwin 27.3.0, Apple M5 Pro with 24 GiB, Node 26.15.0 and Electron 43.1.1 with Chromium 150.0.7871.114 and embedded Node 24.18.0. Rust 1.99.0 and wasm-bindgen 0.2.117 were used for release pilots. Actual GPU runs used Apple Metal 3 with a hardware adapter.

The streaming host accepts Linux and macOS on supported architectures. The Rust binary gates Unix imports and the implementation to those two OS targets, with an unsupported exit entry point for other targets. Execution here covered macOS arm64. Linux, Windows, Intel Mac and packaged production validation remain open. The fixture-only Electron adapter exercises file identity, bounded IPC, symlink rejection, one-shot fallback and stale reply handling in test code. Broader asset and project resolution, packaged binary provenance, signing and CLI/MCP integration remain HOLD.

The codec runs used the same hashed FFmpeg and ffprobe 9.1 binaries with the GPL-enabled build described above. They verify demuxed metadata against Mediabunny 1.50.6 on sampled fixtures. Seek, thumbnails, codec distribution and GStreamer remain HOLD. FFprobe child RSS is missing from all current measured codec fixtures. Node harness RSS measures both arms and is invalid as a substitute for native child RSS.

The root suite exited 0 with 543 tests across eight workspaces. The verified disposable mirror exited 0 for type checks, lint, web and desktop builds, Rust parity (1,011 cases each for native and Wasm), Cargo format, Clippy and Cargo tests. Its sandbox npm test exit 1 is superseded by the root result. Historical archives and this local GPU matrix have distinct source and environment provenance. [Run, source and log hashes](evidence/oxide-gates-20261213/provenance.json).
