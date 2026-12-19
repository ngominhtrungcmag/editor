# Community Handoff & Deferred Verification

This document tracks verification, packaging, migration, and platform tasks that could not be completed on the local macOS arm64 development machine due to hardware, OS version, isolated-account, signing-credential, or live-API-key constraints. Community contributors with the required environment are welcome to pick up any of these items.

## macOS Packaging, Signing & Distribution

See [Deferred pre-distribution checklist](rust-migration/STATUS.md#deferred-pre-distribution-checklist) for context.

- [ ] **Verify runtime on macOS 14 (Sonoma)** — local verification ran on macOS 27.4 (`arm64`) only.
- [ ] **Build and verify Intel (`x86_64`) package** — requires an Intel Mac or cross-arch runtime verification.
- [ ] **Sign app bundle and nested executables/sidecars** — requires an Apple Developer ID certificate (local builds are ad hoc signed).
- [ ] **Notarize and staple distribution artifact** — requires Apple Developer ID credentials and notarization access.
- [ ] **Verify Gatekeeper acceptance on a clean macOS machine** — requires a clean macOS system without local build/dev state.
- [ ] **Validate signed updater delivery** — test the upgrade flow through a test channel and rehearse rollback.

## Isolated macOS GUI & Production Export Verification (M5.00 Phase 2)

See [M5.00 Phase 2 Tauri 2 export capability](rust-migration/evidence/m500-tauri/README.md) and the [capability harness](../scripts/benchmarks/m500-tauri-capability.py).

- [ ] **Run the stock-bundle WKWebView export capability probe** — execute `scripts/benchmarks/m500-tauri-capability.py --run ... --isolated-offline-desktop` in a clean, isolated macOS arm64 GUI account without preexisting Darwin temp `orbital` launch state or shared Keychain entries.
- [ ] **Verify production authentication and checkout flows end-to-end** — requires live production endpoints and an isolated test account.
- [ ] **Collect the 7-case export baseline and evaluate native export gates** — M5.04a, M5.07a, and M8 remain held until capability and bundle provenance pass.

## Real-Profile Migration & Credential Isolation

See [Orbital Studio desktop transition](orbital-transition.md) for staging, manifest, and rollback rules.

- [ ] **Decide and rehearse Keychain service isolation** — resolve shared Keychain service names between the previous Tauri 2 release and Orbital Studio before installing side-by-side.
- [ ] **Run approved real-profile migration and rollback rehearsals** — rehearse both Electron (`studio.diffusion.editor`) and previous Tauri 2 (`studio.diffusion.orbital.tauri2`) origins using verified backups in a fresh destination.

## Cross-Platform Desktop & BYOK Transport (Linux & Windows)

See [BYOK platform rollout gates](byok/PLATFORMS.md) and [BYOK status](byok/STATUS.md).

- [ ] **Validate Tauri 2 host and BYOK Unix socket transport natively on Linux** — test `$XDG_RUNTIME_DIR/diffusionstudio/byok.sock` with `libsecret` and KWallet (previously tested only via macOS simulation).
- [ ] **Implement and validate Windows Tauri host and BYOK named-pipe transport** — add Windows Tauri host support and a logon-SID DACL-protected local named pipe before enabling BYOK CLI/MCP on Windows.

## Live AI Provider Smoke Tests (BYOK)

See [BYOK smoke checks](byok/SMOKE.md) and [BYOK status](byok/STATUS.md).

- [ ] **Run live API smoke tests with real credentials and spend approval** — verify Google Gemini TTS, fal FLUX.2 Klein 9B / Edit, and ElevenLabs (TTS, Music, Sound Effects), which are currently verified with mocked responses only.
- [ ] **Perform a manual UI pass in the running app** — exercise AI Generator and Settings → AI Providers end-to-end in a live desktop session.

## Hosted CI Verification

See [rust-pilot.yml](../.github/workflows/rust-pilot.yml) and [STATUS.md](rust-migration/STATUS.md).

- [ ] **Run Rust pilot, release, and Windows workflows on hosted GitHub Actions runners** — local checks ran offline on macOS arm64; hosted CI runners have not been exercised for these workflows yet.
