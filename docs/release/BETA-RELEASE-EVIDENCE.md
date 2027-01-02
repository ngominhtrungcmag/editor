# Orbital Studio Beta Release Evidence

## 0.216.10-beta.1 — 2027-01-02

- **Scope:** local macOS arm64 Beta from the uncommitted working tree on top of `27ea3e83`, installed at `/Applications/Orbital Studio Beta.app` with an ad hoc signature. Bundle ID: `studio.diffusion.editor.beta`.
- **Checks:** workspace typechecks passed. All workspace tests passed (some skipped). Lint: 0 errors, 9 warnings. Packaged smoke passed (CLI, clean-profile startup with normal and software graphics); `codesign --verify --deep --strict` passed on the installed bundle.
- **Stable 0.216.10:** built from the same tree, installed at `/Applications/Orbital Studio.app` (`studio.diffusion.editor`), same smoke and signature checks. Public release remains on hold pending Developer ID signing, notarization and live updater verification.

## 0.216.9-beta.2 — 2026-12-31

- **Scope:** local macOS arm64 Beta, installed at `/Applications/Orbital Studio Beta.app` with an ad hoc signature. Bundle ID: `studio.diffusion.editor.beta`; URL scheme: `diffusion-beta`.
- **Checks:** workspace typechecks and 87 focused tests passed. Packaged smoke verified TinyASR resources, the CLI, and clean-profile startup with normal and software graphics. `codesign --verify --deep --strict` passed on the installed bundle.
- **Stable 0.216.9:** built separately and installed locally at `/Applications/Orbital Studio.app` with an ad hoc signature. Bundle ID `studio.diffusion.editor`, URL scheme `diffusion`, packaged CLI, and clean-profile startup with normal and software graphics were verified. Public release remains on hold pending Developer ID signing, notarization, and live updater verification.

## 0.216.9-beta.1 — 2026-12-30

- **Scope:** local macOS arm64 Beta candidate. Stable 0.216.9 is on hold pending Developer ID signing, notarization and live updater verification.
- **Preview:** in a synthetic three-window 4K test over 12 cycles, median atlas storage fell from 949 to 506 MiB. The budget remains soft when active clips exceed the minimum tile capacity. Long-session process memory still needs verification.
- **Export:** FFmpeg and AVFoundation confirmed 48,000 samples per channel for a one-second AAC selection at 48 kHz. WebM/Opus timing and padding remain under investigation (#58, #60).

## 0.216.8-beta.1 — 2026-12-29

- **Scope:** source pre-release and local macOS arm64 install. Public installer and auto-update distribution remain on hold pending Developer ID signing, notarization and a live updater check. No Stable release.
- **Build:** `npm run package:beta`, `Orbital Studio Beta.app`, `studio.diffusion.editor.beta`, `diffusion-beta`, separate Beta profile. The local package was ad hoc signed and passed `codesign --verify --deep --strict` before and after staging outside the checkout.
- **Checks:** 1,291 tests passed, 1 skipped. Workspace typechecks passed. Lint: 0 errors, 9 warnings. Packaged CLI checks and clean-profile launches in normal and software graphics modes passed. An isolated Electron session opened a V2 document, compiled its custom entry and saved a new copy with a distinct ID.
- **Migration:** keep the entire project folder together. The editor imports legacy settings into the new document. Save As preserves file links; Collect Project gathers local library media. Windows installation and Explorer file associations remain unverified on hardware.

## Historical evidence: 0.216.1-beta.5

- **Date**: `2026-12-20`
- **Product / Package**: `Orbital Studio` (`@orbital/desktop`)
- **Version**: `0.216.1-beta.5`
- **Beta Gate Verdict**: **`HOLD`** — Core runtime, encoder, CLI, web local-only mode, desktop vaults/sync, headless packaged smoke tests, and real packaged E2E smoke (`open`, `context`, `check`, `capture` PNG, `render` MP4) pass, but beta release remains `HOLD` until production code signing/notarization and live GitHub Releases updater verification (`S10-02`) are completed.

## 1. OS, Package & Artifact Matrix

| Target | Arch | Package Artifact | Signing Status | Verification Status | Evidence |
|---|---|---|---|---|---|
| macOS (`darwin`) | `arm64` | `apps/desktop/out/Orbital Studio-darwin-arm64/Orbital Studio.app` (cleaned after capture) | `HOLD` (`SKIP_SIGN=1` unsigned local build) | Headless smoke & packaged E2E (`open`, `context`, `check`, `capture`, `render`) **PASS** | [S10-01-PACKAGED-SMOKE.md](file:///Users/ngominhtrung/sources/github/editor/docs/release/S10-01-PACKAGED-SMOKE.md), [S10-02-SIGNING-UPDATER-UPGRADE.md](file:///Users/ngominhtrung/sources/github/editor/docs/release/S10-02-SIGNING-UPDATER-UPGRADE.md) |
| macOS (`darwin`) | `x64` | `Orbital Studio-darwin-x64` / DMG | `HOLD` (not built locally) | `HOLD` | [forge.config.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/forge.config.ts) |
| Windows (`win32`) | `x64` | `Orbital Studio.exe` / Squirrel Setup | `HOLD` (fail-closed without Trusted Signing env) | Squirrel unit tests **PASS**; installer **`HOLD`** | [squirrel.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/squirrel.test.ts), [S10-02-SIGNING-UPDATER-UPGRADE.md](file:///Users/ngominhtrung/sources/github/editor/docs/release/S10-02-SIGNING-UPDATER-UPGRADE.md) |

## 2. Sprint 0–10 Acceptance Checklist

| Task | Scope | Status | Evidence |
|---|---|---|---|
| `S0-01` | Owner module audit & baseline | `PASS` | [ORBITAL-ELECTRON-BASELINE.md](file:///Users/ngominhtrung/sources/github/editor/docs/ORBITAL-ELECTRON-BASELINE.md) |
| `S0-02` | Composition contract v1 | `PASS` | [composition.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/composition.ts), [composition.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/composition.test.ts) |
| `S0-03` | `orbital-basic` fixture & smoke tests | `PASS` | [tests/fixtures/orbital-basic/](file:///Users/ngominhtrung/sources/github/editor/tests/fixtures/orbital-basic/), [fixture.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/fixture.test.ts), [fixture-smoke.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/fixture-smoke.test.ts) |
| `S1-01` | Canonical frame clock | `PASS` | [frame-clock.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/clock/frame-clock.ts), [frame-clock.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/clock/frame-clock.test.ts) |
| `S1-02` | World `Composition` trait & encoder wiring | `PASS` | [world.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/world.ts), [world.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/world.test.ts) |
| `S1-03` | Deterministic render verification | `PASS` | [deterministic-render.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/deterministic-render.test.ts) |
| `S2-01` | `ReadinessBarrier` & `Readiness` trait | `PASS` | [barrier.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/readiness/barrier.ts), [barrier.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/readiness/barrier.test.ts) |
| `S2-02` | Timeout, retry & cancellation | `PASS` | [lifecycle.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/readiness/lifecycle.ts), [lifecycle.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/readiness/lifecycle.test.ts) |
| `S2-03` | Buffering guard & readiness diagnostics | `PASS` | [diagnostics.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/readiness/diagnostics.ts), [diagnostics.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/readiness/diagnostics.test.ts) |
| `S3-01` | Frame SHA-256 hash & golden capture | `PASS` | [frame-hash.ts](file:///Users/ngominhtrung/sources/github/editor/packages/encoder/src/frame-hash.ts), [frame-hash.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/encoder/src/frame-hash.test.ts) |
| `S3-02` | Progress FIFO queue & `RenderManifest` v1 | `PASS` | [manifest.ts](file:///Users/ngominhtrung/sources/github/editor/packages/encoder/src/manifest.ts), [manifest.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/encoder/src/manifest.test.ts) |
| `S3-03` | CLI contract (`--json`, `--timeout`, exit codes) | `PASS` | [contract.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/contract.ts), [contract.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/contract.test.ts) |
| `S4-01` | `CompositionPlayer` core state/controls | `PASS` | [composition-player.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/player/composition-player.ts), [composition-player.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/player/composition-player.test.ts) |
| `S4-02` | Canvas & scrubber player integration | `PASS` | [player-canvas-scrubber.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/web/src/engine/player-canvas-scrubber.test.ts) |
| `S4-03` | Thumbnail, filmstrip & preflight services | `PASS` | [services.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/player/services.ts), [services.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/player/services.test.ts) |
| `S5-01` | `TimelineState` v1 model & serialize/restore | `PASS` | [state.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/timeline/state.ts), [state.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/timeline/state.test.ts) |
| `S5-02` | Timeline command API & undo/redo | `PASS` | [commands.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/timeline/commands.ts), [commands.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/timeline/commands.test.ts) |
| `S5-03` | Input props, dynamic metadata & CLI `--props` | `PASS` | [props.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/props.ts), [props.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/contract/props.test.ts) |
| `S6-01` | `orbital` CLI bin, shared service & `history` | `PASS` | [service.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/service.ts), [service.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/service.test.ts) |
| `S6-02` | Project context snapshot & 7-stage render loop | `PASS` | [production-loop.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/production-loop.ts), [production-loop.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/production-loop.test.ts) |
| `S6-03` | P0 agent skills (`/orbital*`) | `PASS` | [docs/skills/](file:///Users/ngominhtrung/sources/github/editor/docs/skills/), [skills.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/skills.test.ts) |
| `S7-01` | Source-editable registry (`search` / `add`) | `PASS` | [registry.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/registry.ts), [registry.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/registry.test.ts) |
| `S7-02` | `FRAME.md` & design token validator | `PASS` | [FRAME.md](file:///Users/ngominhtrung/sources/github/editor/docs/brand/FRAME.md), [design-tokens.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/design-tokens.ts), [design-tokens.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/design-tokens.test.ts) |
| `S8-01` | P2 catalog blocks (5 categories) | `PASS` | [catalog-blocks.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/catalog-blocks.ts), [catalog-blocks.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/catalog-blocks.test.ts) |
| `S8-02` | Caption transcript model & font/overflow preflight | `PASS` | [captions/model.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/captions/model.ts), [captions.test.ts](file:///Users/ngominhtrung/sources/github/editor/packages/runtime/src/captions/captions.test.ts) |
| `S8-03` | Catalog visual regression & strict thresholds | `PASS` | [catalog-regression.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/catalog-regression.ts), [catalog-regression.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/cli/src/catalog-regression.test.ts) |
| `S9-01` | Local-only mode & `safeStorage` OAuth vault | `PASS` | [local-mode.ts](file:///Users/ngominhtrung/sources/github/editor/apps/web/src/lib/local-mode.ts), [oauth-vault.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/credentials/oauth-vault.ts) |
| `S9-02` | Credential-safe settings & project sync payloads | `PASS` | [payload.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/sync/payload.ts), [payload.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/sync/payload.test.ts) |
| `S9-03` | Offline sync queue & explicit conflict policies | `PASS` | [offline-queue.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/sync/offline-queue.ts), [offline-queue.test.ts](file:///Users/ngominhtrung/sources/github/editor/apps/desktop/src/sync/offline-queue.test.ts) |
| `S10-01` | Packaged macOS smoke & interactive E2E test | `PASS` (`DONE`) | [S10-01-PACKAGED-SMOKE.md](file:///Users/ngominhtrung/sources/github/editor/docs/release/S10-01-PACKAGED-SMOKE.md) |
| `S10-02` | Signing/updater audit & clean/upgrade profile tests | `PASS` (local) / `BLOCKED` (`HOLD` signing & live feed) | [S10-02-SIGNING-UPDATER-UPGRADE.md](file:///Users/ngominhtrung/sources/github/editor/docs/release/S10-02-SIGNING-UPDATER-UPGRADE.md) |
| `S10-03` | Beta release evidence & checklist | `PASS` (`HOLD` verdict for `S10-02`) | `docs/release/BETA-RELEASE-EVIDENCE.md` |

## 3. Updater, Signing & Notarization Status

- **Signing & Notarization (`HOLD`)**: `apps/desktop/forge.config.ts` enables `osxSign` / `osxNotarize` and fail-closed `windowsSign`, but local packaging ran with `SKIP_SIGN=1`. `codesign --verify --deep --strict` reported an unsigned local `.app` (`code has no resources but signature indicates they must be present`). Release CI must supply Apple Developer ID & Windows Trusted Signing credentials before shipping.
- **Updater & Upgrade (`PASS` local / `HOLD` live feed)**: `handleSquirrelEvent()` and `update-electron-app` are wired in `apps/desktop/src/main.ts`, `userData` preserves `<appData>/Diffusion Studio`, and `squirrel.test.ts` + `upgrade-profile.test.ts` pass. Live GitHub Releases auto-update polling remains `HOLD` until a signed release is published.

## 4. Known Limitations & Post-Beta Deferrals

- **Local packager**: `SKIP_SIGN=1 npm run package --workspace=@orbital/desktop` (`0.216.1-beta.5`) packages cleanly on macOS via `apps/desktop/scripts/package-local.mjs`, avoiding the Node `v26.15.1` `@electron/packager` `extract-zip` stall.
- **Packaged CLI & E2E verification**: `node apps/desktop/scripts/packaged-smoke.mjs` verifies bundle layout, `--help` (including `tokens`), `registry search --json`, `registry verify --json`, `tokens validate --json`, `context --dir tests/fixtures/orbital-basic --json`, and clean-profile Electron launch/exit. Live packaged `Orbital Studio.app` DAPI E2E (`open`, `context`, `check wval4n`, `capture wval4n` -> `0f.png` `73,421` bytes, `render wval4n` -> `orbital-basic.mp4` `234,054` bytes) also passed.
- **Release signing & live updater (`HOLD`)**: Production Apple/Windows code signing, notarization, and live GitHub Releases auto-updater feed remain `HOLD` under `S10-02`.
- **Pre-existing test notes**:
  - `apps/web/src/engine/create-engine.test.ts`: pre-existing `Legacy history` test fails because `installLegacyDesktop` is a no-op in `src/lib/desktop.ts`.
  - `packages/runtime/src/media/track-cache.test.ts`: 1 pre-existing skipped test.
- **Post-beta deferrals** (explicitly excluded from V1 beta): reverse video to editable project, Docker/CI render, remote render backend, large media sync, and full marketplace.
