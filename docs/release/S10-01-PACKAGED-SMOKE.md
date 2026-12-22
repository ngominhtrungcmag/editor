# S10-01 – Packaged Smoke Test Evidence

- **Date**: 2026-12-20
- **OS / Arch**: `darwin` / `arm64`
- **Package Name & Version**: `Orbital Studio` (`@orbital/desktop@0.216.1-beta.5`)
- **Artifact Path**: `apps/desktop/out/Orbital Studio-darwin-arm64/Orbital Studio.app` (cleaned after verification)
- **Signing Mode**: Unsigned local package (`SKIP_SIGN=1`)

## Commands Executed

1. Build & local package (`SKIP_SIGN=1 npm run package --workspace=@orbital/desktop` running `build`, `build:web`, `stage:cli`, `stage:runtime`, `stage:docs`, and `node scripts/package-local.mjs`): exited `0` (25s).
2. Smoke script (`node apps/desktop/scripts/packaged-smoke.mjs`): exited `0` (including `context --dir tests/fixtures/orbital-basic --json` with `schemaVersion: 1`, `status: "ok"`).
3. Real interactive packaged E2E smoke test against `apps/desktop/out/Orbital Studio-darwin-arm64/Orbital Studio.app` (isolated temp copy of `tests/fixtures/orbital-basic`, isolated temp `--user-data-dir` and `HOME`, signed-out / local-only mode, DAPI ready on `http://127.0.0.1:3274` in `505ms`):
   - `dapi open <tempFixtureDir> --json --timeout 15000`: exited `0` (`218ms`, `id: "orbital-basic-v1"`, `name: "Orbital Basic Fixture"`).
   - `dapi context --json --timeout 15000`: exited `0` (`257ms`, `fontFamilies: ["Inter"]`).
   - `dapi check wval4n --json --timeout 15000`: exited `0` (`208ms`, `nodes: 5`, `byKind: { scene: 1, text: 1, image: 1, shape: 2 }`, `depth: 1`, `duration: 16`, `issues: []`).
   - `dapi capture wval4n --times 0s --output <tempOutDir> --json --timeout 20000`: exited `0` (`255ms`, created `0f.png`, `73,421` bytes).
   - `dapi render wval4n <tempOutDir>/orbital-basic.mp4 --json --timeout 60000`: exited `0` (`2479ms`, `1920x1080`, `duration: 16`, `avc`/`aac` MP4, created `orbital-basic.mp4`, `234,054` bytes).

## Passed Checks

| Check | Result | Details |
|---|---|---|
| Bundle layout | PASS | Verified `Contents/MacOS/Orbital Studio`, `dist/main.js`, `dist/preload.js`, `dist/agent-host.mjs`, `web/index.html`, `cli/dapi.js`, `cli/bin/dapi`, `runtime/`, `docs/`, `docs/skills/editor.md`, `docs/brand/FRAME.md` |
| Packaged CLI `--help` | PASS | `Contents/Resources/cli/bin/dapi --help` exited `0` with `orbital`, `open`, `context`, `check`, `capture`, `render`, `history`, `registry`, `tokens` |
| Packaged CLI `registry search --json` | PASS | Exited `0`, plain ANSI-free JSON, `schemaVersion: 1`, `status: "ok"`, `blockCount: 5` |
| Packaged CLI `registry verify --json` | PASS | Exited `0`, plain ANSI-free JSON, `schemaVersion: 1`, `status: "ok"`, `passed: true` |
| Packaged CLI `tokens validate --json` | PASS | Exited `0`, plain ANSI-free JSON, `schemaVersion: 1`, `status: "ok"`, `ok: true` |
| Packaged CLI `context --dir ... --json` | PASS | Exited `0`, plain ANSI-free JSON, `schemaVersion: 1`, `status: "ok"` on `tests/fixtures/orbital-basic` |
| Clean-profile Electron launch | PASS | Launched with isolated temp `HOME` and `--user-data-dir`, stayed alive `5000ms`, exited cleanly with zero leftover Electron processes |
| Packaged E2E `open` + `context` + `check` | PASS | Live packaged `Orbital Studio.app` DAPI `127.0.0.1:3274` ready in `505ms`; `open` (`218ms`), `context` (`257ms`), `check wval4n` (`208ms`, `5` nodes, `0` issues) all exited `0` |
| Packaged E2E `capture` PNG | PASS | `dapi capture wval4n --times 0s --output <tempOutDir> --json --timeout 20000` exited `0` (`255ms`), wrote `0f.png` (`73,421` bytes) |
| Packaged E2E `render` MP4 | PASS | `dapi render wval4n <tempOutDir>/orbital-basic.mp4 --json --timeout 60000` exited `0` (`2479ms`), wrote `orbital-basic.mp4` (`234,054` bytes, `1920x1080`, `avc`/`aac`) |

## Status & `HOLD` Items

- **`S10-01` Status**: **`DONE`** — All headless bundle/CLI checks and all 5 real packaged E2E steps (`open`, `context`, `check`, `capture` PNG, `render` MP4) passed on the packaged `Orbital Studio.app`.
- **Unsigned build (`HOLD` -> `S10-02`)**: Packaged with `SKIP_SIGN=1`; Apple code signing, notarization, and live GitHub Releases auto-updater checks remain `BLOCKED` (`HOLD`) in `S10-02`.
- **Local packager note**: `npm run package --workspace=@orbital/desktop` uses `scripts/package-local.mjs` on macOS, avoiding the Node `v26.15.1` `@electron/packager` `extract-zip` stall.
- **Docs staging note**: `apps/desktop/scripts/stage-docs.mjs` copies `<repoRoot>/docs` into `apps/desktop/docs` during packaging, so skill files added only under `apps/desktop/docs/skills/` are overwritten unless also present in `<repoRoot>/docs/skills/`.
