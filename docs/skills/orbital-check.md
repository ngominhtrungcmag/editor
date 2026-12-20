# `/orbital-check` — Orbital Preflight & Diagnostics

Runs deterministic preflight validation on a composition (`CompositionDefinition` v1, asset readiness, font loading/preflight, timing, and zero-duration/transparent node checks) without rendering video.

## Trigger

- User invokes `/orbital-check` or an agent reaches the `check` stage after editing a composition or before `capture`/`render`.

## Input

- `sceneId`: required composition/scene identifier.
- Optional `timeoutMs` (`--timeout <ms>`): positive integer timeout in milliseconds.

## Tool Contract

```sh
orbital check <sceneId> --json [--timeout <ms>]
```

- Uses `@orbital/dapi` `check` schema and `CliEnvelope` v1.
- Exit codes:
  - `0` (`ok`): zero `error`-severity issues found (warnings may still be present in `data.issues`).
  - `2` (`input_error`): invalid `sceneId` or invalid `--timeout`.
  - `3` (`render_error`): one or more `error`-severity issues (`CHECK_FAILED`), app not running (`APP_NOT_RUNNING`), or timeout (`TIMEOUT`).
  - `4` (`cancelled`): aborted via `SIGINT`/`SIGTERM` or `AbortSignal` (`CANCELLED`).

## Output Schema

```json
{
  "schemaVersion": 1,
  "command": "check",
  "status": "ok",
  "exitCode": 0,
  "data": {
    "stats": {
      "nodes": 12,
      "byKind": { "scene": 1, "sequence": 2 },
      "depth": 3,
      "duration": 150
    },
    "issues": []
  }
}
```

When `error`-severity issues exist (`exitCode: 3`):

```json
{
  "schemaVersion": 1,
  "command": "check",
  "status": "render_error",
  "exitCode": 3,
  "error": {
    "code": "CHECK_FAILED",
    "message": "Found 1 error-severity issue(s) in \"Hero\".",
    "remediation": "Resolve the reported check issues before rendering."
  },
  "data": {
    "stats": { "nodes": 12, "byKind": { "scene": 1 }, "depth": 3, "duration": 150 },
    "issues": [
      { "code": "FONT_UNAVAILABLE", "severity": "error", "message": "Missing font Inter" }
    ]
  }
}
```

## Verification

- `exitCode === 0` and `data.issues.filter(i => i.severity === 'error').length === 0`.
- Follow with `/orbital-capture` (`orbital capture <sceneId> --json`) to visually confirm rendered pixels; `check` passing alone does not verify visual quality.

## Recovery

- `APP_NOT_RUNNING`: start the app with `orbital open -b` and retry `orbital check`.
- `CHECK_FAILED`: inspect each item in `data.issues` (missing asset, unavailable font, black/transparent frame, readiness timeout) and fix in source before re-checking.
- `TIMEOUT` (exit `3`) or `INVALID_TIMEOUT` (exit `2`): pass a valid positive `--timeout <ms>` or optimize heavy asset loads.
- `CANCELLED` (exit `4`): re-run `orbital check <sceneId> --json` when ready.

## User Confirmation Required

- None for read-only diagnostics (`orbital check` does not mutate project files or export media).
- Ask the user before replacing missing paid/licensed fonts or downloading external assets to fix preflight errors.
