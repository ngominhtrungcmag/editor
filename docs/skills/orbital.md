# `/orbital` — Orbital Production Orchestrator

Orchestrates end-to-end video composition work in Orbital using the strict 7-stage production loop:

```text
context -> plan -> edit -> check -> capture -> inspect -> render
```

Compile or `check` passing alone is never sufficient to claim success. Every edit must be verified with `capture` and visual `inspect` before completing, and `render` runs only when explicitly requested.

## Trigger

- User invokes `/orbital` or asks to create, edit, debug, verify, or export an Orbital video project.
- An agent needs a single entrypoint that coordinates `open`, `context`, `check`, `capture`, `render`, and `history`.

## Input

- `projectDir`: local folder containing the Orbital project (`index.tsx` / `index.ts`, `assets.yml`, optional `FRAME.md` or `docs/brand/FRAME.md`).
- `sceneId`: target composition/scene identifier (discovered via `orbital context --json` if omitted).
- `goal`: desired edit, fix, or render deliverable.
- Optional `propsFile` (`--props <file>`) and `timeoutMs` (`--timeout <ms>`).

## Tool Contract

Run all CLI commands with `--json` so output is terminal-independent plain JSON:

1. `orbital open [projectDir] --background --json` — launch or attach to Orbital and open the project folder.
2. `orbital context --json` — inspect active project, entry source, assets, `FRAME.md`, and revision.
3. `orbital check <sceneId> --json [--timeout <ms>]` — run preflight diagnostics on composition contract, assets, fonts, and readiness.
4. `orbital capture <sceneId> -t <times...> --resolution 360|540|720|1080 --json [--timeout <ms>]` — capture deterministic PNG frames / contact sheets with SHA-256 hashes.
5. `orbital render <sceneId> [output] --preset preview|draft|final --start-frame <n> --end-frame <n> --json [--props <file>] [--timeout <ms>]` — use a fast review render, a short range render, or encode final video/audio (only when requested).
6. `orbital history --dir <projectDir> --limit <n> --json` — inspect project or git revision history.

CLI exit codes:
- `0` (`ok`): stage succeeded.
- `2` (`input_error`): invalid arguments, missing/invalid `--props` JSON, or bad `--timeout`/`--limit`.
- `3` (`render_error`): `check` error issues (`CHECK_FAILED`), runtime timeout (`TIMEOUT`), or encoder failure (`RENDER_ERROR`).
- `4` (`cancelled`): aborted via `SIGINT`/`SIGTERM` or `AbortSignal` (`CANCELLED`).

## Output Schema

Every CLI invocation returns `CliEnvelope` v1 (`schemaVersion: 1`), and the full orchestrator loop produces `RenderLoopSummary`:

```json
{
  "schemaVersion": 1,
  "command": "render",
  "status": "ok",
  "exitCode": 0,
  "data": {
    "version": 1,
    "status": "succeeded",
    "completedStages": ["context", "plan", "edit", "check", "capture", "inspect", "render"],
    "changedFiles": ["index.tsx"],
    "outputs": [
      { "kind": "capture", "path": "/tmp/0f.png", "frameHash": "sha256:..." },
      { "kind": "render", "path": "exports/Hero.mp4" }
    ],
    "warnings": [],
    "unresolvedErrors": [],
    "revision": 1
  }
}
```

## Verification

- `collectProjectContext` completed before planning or editing.
- `orbital check <sceneId> --json` exited `0` with zero error-severity issues.
- `orbital capture <sceneId> --json` produced frame PNGs that were visually inspected against the brief and `FRAME.md`.
- If `render` was requested, `orbital render <sceneId> --json` exited `0` and produced the output file + `RenderManifest`.

## Recovery

- Exit code `2`: fix invalid flags, `--timeout`, or `--props` JSON syntax/path using `error.remediation` and retry.
- Exit code `3` (`APP_NOT_RUNNING` or `CHECK_FAILED` or `TIMEOUT`): launch Orbital (`orbital open -b`), resolve reported `check` diagnostics (missing assets/fonts/timing), or increase `--timeout`.
- Exit code `4`: re-run when ready; partial exports are cancelled cleanly.

## User Confirmation Required

- Before running final `orbital render` / overwriting an existing output video when the user only asked for an edit or preview.
- Before running cloud or paid generation tools (`generate` without `--provider` local BYOK) or modifying files outside the project folder.

## Fast production path

For agent-driven iteration, use `check -> capture --resolution 360 -> inspect` first. Use `render --preset preview` only when a short encoded video is needed. Use `render --preset draft` after timing and audio changes are stable. Run the default render or `--preset final` once for the deliverable.

For a single beat, add `--start-frame` and `--end-frame` rather than encoding the entire scene. Keep the range half-open and within the workarea.

Keep batch work bounded. Capture representative frames instead of every frame, render one scene at a time, and record the selected preset and resolution in the agent handoff. The final render remains the quality authority.
