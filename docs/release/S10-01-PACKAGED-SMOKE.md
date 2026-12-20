# S10-01 – Packaged Smoke Test Evidence

- **Date**: 2026-12-20
- **OS / Arch**: `darwin` / `arm64`
- **Package Name & Version**: `Orbital Studio` (`@orbital/desktop@0.216.1-beta.2`)
- **Artifact Path**: `apps/desktop/out/Orbital Studio-darwin-arm64/Orbital Studio.app`
- **Signing Mode**: Unsigned local package (`SKIP_SIGN=1`)

## Commands Executed

1. Build & stage (`SKIP_SIGN=1 npm run package --workspace=@orbital/desktop` built `main.js`, `preload.js`, `agent-host.mjs`, `native`, `web`, `cli`, `runtime`, `docs`; packaging finalized with Node v24.24.0 via `PATH="/opt/homebrew/Cellar/node@24/24.24.0/bin:$PATH" SKIP_SIGN=1 npm exec --workspace=@orbital/desktop -- electron-forge package`): exited `0`.
2. Smoke script (`node apps/desktop/scripts/packaged-smoke.mjs`): exited `0`.

## Passed Checks

| Check | Result | Details |
|---|---|---|
| Bundle layout | PASS | Verified `Contents/MacOS/Orbital Studio`, `dist/main.js`, `dist/preload.js`, `dist/agent-host.mjs`, `web/index.html`, `cli/dapi.js`, `cli/bin/dapi`, `runtime/`, `docs/`, `docs/skills/editor.md`, `docs/brand/FRAME.md` |
| Packaged CLI `--help` | PASS | `Contents/Resources/cli/bin/dapi --help` exited `0` with `orbital`, `open`, `context`, `check`, `capture`, `render`, `history`, `registry` |
| Packaged CLI `registry search --json` | PASS | Exited `0`, plain ANSI-free JSON, `schemaVersion: 1`, `status: "ok"`, `blockCount: 5` |
| Clean-profile Electron launch | PASS | Launched with isolated temp `HOME` and `--user-data-dir`, exited cleanly with zero leftover Electron processes |

## Honest Limitations & `HOLD` Items

- **Interactive GUI preview / capture / WebCodecs render (`HOLD`)**: Interactive canvas playback, timeline scrubbing, and full WebCodecs video export inside the live packaged Electron window require an unlocked desktop GUI session and remain `HOLD` for interactive QA.
- **Unsigned build (`HOLD` -> `S10-02`)**: Packaged with `SKIP_SIGN=1`; Apple code signing, notarization, and auto-updater checks are tracked in `S10-02`.
- **Node 26 packager note**: Node `v26.15.1` stalled inside `@electron/packager` `extract-zip`, whereas Node `v24.24.0` completed packaging in ~1s.
- **Docs staging note**: `apps/desktop/scripts/stage-docs.mjs` copies `<repoRoot>/docs` into `apps/desktop/docs` during packaging, so skill files added only under `apps/desktop/docs/skills/` are overwritten unless also present in `<repoRoot>/docs/skills/`.
