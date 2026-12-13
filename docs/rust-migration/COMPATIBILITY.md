# Build and verification

Use Node 24.24 with npm and rustup on PATH. Stable npm ci and npm run build need no Rust. For the optional pilot from the repository root run

```sh
npm ci
(cd rust && cargo fmt --all -- --check && cargo clippy --workspace --all-targets --all-features --locked -- -D warnings && cargo test --workspace --locked)
rustup run 1.99.0 cargo install wasm-bindgen-cli --version 0.2.117 --locked
npm run rust:test:parity
npm run build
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
