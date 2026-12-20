# `/orbital-render` — Orbital Deterministic Video/Audio Render

Exports an Orbital composition to MP4, WebM, MOV, or Ogg with optional `--props <file>` JSON input, dynamic metadata resolution before render, and `RenderManifest` v1 output.

## Trigger

- User explicitly invokes `/orbital-render` or asks to render/export a composition to a deliverable video or audio file.
- Do not trigger solely for visual verification; use `/orbital-capture` instead.

## Input

- `sceneId`: required composition/scene identifier.
- Optional `output`: output file path (extension selects container format: `.mp4`, `.webm`, `.mov`, `.ogg`).
- Optional `propsFile` (`--props <file>`): path to a JSON file containing composition `inputProps`.
- Optional `timeoutMs` (`--timeout <ms>`): positive integer timeout in milliseconds.

## Tool Contract

```sh
orbital render <sceneId> [output] [--props <file>] [--timeout <ms>] --json
```

- Validates `--props <file>` before invoking `@orbital/dapi` `export` (`loadPropsFile` checks existence and valid JSON).
- Encoder resolves `inputProps` and `resolveMetadata` via `resolveDynamicMetadata` prior to `warmupAssets` and frame encoding, and writes `RenderManifest` v1 (`composition`, `props`, `assets`, `output`, `errors`).
- Exit codes:
  - `0` (`ok`): render completed and output file written.
  - `2` (`input_error`): missing `--props` file (`PROPS_FILE_NOT_FOUND`), invalid JSON (`INVALID_PROPS_JSON`), invalid `--timeout`, or bad arguments.
  - `3` (`render_error`): encoder failure (`RENDER_ERROR`), codec/resolution unsupported, app not running (`APP_NOT_RUNNING`), or timeout (`TIMEOUT`).
  - `4` (`cancelled`): aborted via `SIGINT`/`SIGTERM` or `AbortSignal` (`CANCELLED`).

## Output Schema

```json
{
  "schemaVersion": 1,
  "command": "render",
  "status": "ok",
  "exitCode": 0,
  "data": {
    "path": "/abs/path/exports/Hero.mp4",
    "width": 1920,
    "height": 1080,
    "duration": 5,
    "size": 1048576,
    "inputProps": { "title": "Launch" },
    "config": { "format": "mp4" }
  }
}
```

## Verification

- Pre-render `orbital check <sceneId> --json` and `orbital capture <sceneId> --json` already passed.
- `orbital render` returned `exitCode: 0`, non-zero output file size, and expected `width`/`height`/`duration`.
- When `inputProps` were supplied, verify `data.inputProps` (and `RenderManifest.props` when emitted) matches the JSON file.

## Recovery

- Exit `2` (`PROPS_FILE_NOT_FOUND` / `INVALID_PROPS_JSON` / `INVALID_TIMEOUT`): verify `--props` file path and JSON syntax, or pass a positive integer `--timeout`.
- Exit `3` (`RENDER_ERROR` / `TIMEOUT`): run `orbital check <sceneId> --json` for readiness/asset issues, lower resolution/bitrate if codec rejects dimensions, or increase `--timeout`.
- Exit `4` (`CANCELLED`): re-run `orbital render` when ready; cancelled exports do not leave a valid final deliverable.

## User Confirmation Required

- Always confirm with the user before starting a full `orbital render` if the user did not explicitly request an export, or if the target `output` path already exists and would be overwritten.
