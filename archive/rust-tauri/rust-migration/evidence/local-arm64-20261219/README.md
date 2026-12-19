# Standalone macOS arm64 build and acceptance

19 December 2026, macOS 27.4 on arm64. The product build used an isolated snapshot of the local working source based on `906a71f9011b495fe1c1122442c7cc6c5c06e494`, with the current working changes and cached dependencies. The 1,584-file source manifest digest was `fd570da183c3896ab80fe4c74bcabd949b14b00a523b8a3a24ee45ae6aae29c1`. This identifies the local candidate, which was not a clean build of the named commit. Product and fixture packages used ad hoc signing. The target excludes Intel, macOS 14 runtime, production OAuth and distribution.

## Build and runtime

- `ORBITAL_TAURI2_BUN_OFFLINE=1 CARGO_NET_OFFLINE=true npm run make:tauri2` passed. `node scripts/tauri2/launch.mjs smoke` passed with the same offline environment.
- The product bundle was copied out of the checkout and passed `node scripts/tauri2/verify-bundle.mjs <app>` again. It measured 218,823,596 unique regular-file bytes. The verifier passed for the Rust host, compiled agent host, CLI and Apple AI helper.
- With only system directories on `PATH`, the relocated native host compiled a fixture with a JSON import and rejected malformed JSON. The bundled agent host passed its stdio handshake, ping and shutdown. The bundled `orbital-cli --help` ran from outside the checkout.
- `node scripts/tauri2/smoke.mjs --boot-only <app>` passed on the relocated copy with an isolated temporary home. The product reached the signed-out Guest dashboard, served MCP and exited with code 0 after Command–Q.
- A second product run created a draft, edited the stage background to `#345678`, saved it to a separate directory through the native Save dialog, and reopened it through the native picker and trust prompt. The inspector showed `345678` after reopen. The saved package contained the project ID and display name, and the saved JSX contained `#345678`. The product exited with code 0.
- `node scripts/tauri2/smoke.mjs --app <smoke.app>` passed on the fixture bundle. The runner verified creation, persisted JSX, reopen, WAV import and probe, HTML paint in offline capture and actual preview, decoded MP4 pixels, synthetic audio and clean shutdown. The final run extended the manual Quit window to 75 seconds. Earlier attempts hit a locked screen, a Quit timeout and two MCP reopen errors. The final run passed with separate actions for each native consent dialog. Dock hide/reopen was not exercised.

## Test matrix

| Check | Result |
| --- | --- |
| `npm run check` | PASS |
| `npm test` | 806 passed, 1 skipped |
| `npm run lint` | 0 errors, 4 warnings in existing web project code |
| Tauri `cargo test --locked` with pinned Bun on `PATH` | 206 passed, 2 ignored |
| Focused Node tests for DAPI, chat, sidecar, launch, bundle verification, audio, callback and benchmark harness | 38 passed |
| Pinned Bun chat-memory, vault and BYOK recovery tests | 15 passed |

## Remaining migration gates

The product bundle is runnable on the local arm64 Mac with WKWebView and the packaged helpers. The local Save As and standalone smoke gates pass. The full codec and edit/reload corpus, stock-bundle RSS and runtime comparison, native media/export promotion, packaged concurrent multi-project isolation, live-provider smoke and real-Keychain acceptance remain open. The stock export benchmark's clean-account preflight cannot run in this login because its Darwin temp directory already contains Orbital launch state. The isolated fixture and product boots did not modify the account's Keychain or migrate a real profile.

## Product executable SHA-256

```text
5923d8d0fed1d5a01986fea738ffd35898d95952c0fc7065291e4bc9e801460f  orbital-agent-host
30a0fbc4ecbc90a8d1a49124d2f75436f7cede721f902d2aa2231b17c6c99cfc  orbital-apple-ai
698946791cf6ffcf95fd80ba7f4fc6cac58da92da956e9679bd01305415acbef  orbital-cli
fe11b7f1e613c6d860c813e8840fb1918f48846f7ba8bf0b065ea8eebe260569  orbital-desktop-tauri2
```
