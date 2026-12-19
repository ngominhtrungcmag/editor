# M8.06 — BYOK vault and private RPC

baseline_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
candidate_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
branch: codex-m8-06
platform: macOS arm64, macOS Security framework
scope: `apps/desktop-tauri2/src/vault.rs`, `apps/desktop-tauri2/sidecar/byok.ts`, `apps/desktop-tauri2/sidecar/private-byok.ts`, `apps/desktop-tauri2/src/sidecar.rs`
commands:
  - `cargo test --manifest-path apps/desktop-tauri2/Cargo.toml vault::tests --locked` (with a disposable empty `web/index.html` because a clean checkout has no built frontend)
  - `node scripts/tauri2/pinned-bun.mjs -- test scripts/tauri2/byok-recovery.test.ts scripts/tauri2/vault.test.ts`
tests: PASS — 4 Rust vault contract tests and 9/9 pinned Bun vault and recovery tests in the integrated checkout
parity: PASS — request validation, provider allow-list, record versioning, masked summaries and feature-specific Keychain service selection are covered
benchmark: NONE
rollback: PASS — no production source changed; the existing Electron/browser BYOK path remains unchanged
decision: HOLD
blockers: real Keychain save/remove, native credential dialog, private socket and clean packaged GUI replay require a GUI-capable account
next_action: perform a clean-account packaged Keychain/BYOK smoke without real provider credentials

The Rust host owns Keychain access and only exposes validated provider operations to the sidecar through reverse RPC. Credentials are never accepted from renderer payloads, agent access requires explicit policy, paid requests retain recovery checkpoints, and paid submission failures do not retry or fall back to Cloud.
