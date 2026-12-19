# Tauri 2 packaging gate checklist — 2026-12-19

This checklist records the packaging work that can run from the current
checkout. It does not close any release gate.

## Feature matrix

| Profile | Build path | Native feature or identity | Verification |
| --- | --- | --- | --- |
| Development | `npm run dev:desktop:tauri2` | Development host | Manual desktop run |
| Product build | `npm run build:desktop:tauri2` | Default Tauri bundle, `studio.orbital.editor` | `verify-bundle.mjs <app>` |
| Product make | `npm run make:tauri2` | `custom-protocol`, product bundle | `verify-bundle.mjs <app>` |
| Packaged smoke | `node scripts/tauri2/launch.mjs smoke` | `packaged-smoke`, `studio.orbital.editor.smoke` | `verify-bundle.mjs <app> --smoke`, `smoke.mjs` |
| Electron cutover fixture | `node scripts/tauri2/launch.mjs make --cutover` | `custom-protocol,electron-cutover` | `verify-bundle.mjs <app> --cutover` |
| Updater fixture | `node scripts/tauri2/updater-fixture.mjs` | `updater-fixture` | Fixture preflight |

## Checks run

- `node --test scripts/tauri2/verify-bundle.test.mjs` passed 8/8. The tests
  cover ad hoc preflight, bundle identity, resource safety, architecture and
  minimum macOS checks, Developer ID requirements and smoke/cutover modes.
- `node --test scripts/tauri2/launch.test.mjs` was not runnable in this
  isolated worker worktree because the worktree has no installed `esbuild`
  package. No product bundle was accepted as evidence from that command.

## Gate disposition

The verifier's synthetic tests pass, but the packaging gate remains **HOLD**.
This run did not establish a clean-account product WKWebView smoke, Intel
runtime, macOS 14 runtime, Developer ID signing, notarization, Gatekeeper
acceptance, SBOM provenance or the matched media/timing/RSS corpus. Those
requirements remain governed by `STATUS.md` and `ADR.md`.
