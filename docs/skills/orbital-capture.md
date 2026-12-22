# `/orbital-capture` — Orbital Frame Capture & Visual Inspection

Captures deterministic still frames or contact sheets from an Orbital composition for visual inspection and SHA-256 frame-hash verification. Prefer `capture` over `render` for all visual checks.

## Trigger

- User invokes `/orbital-capture` or an agent reaches the `capture` / `inspect` stages after `orbital check` passes.

## Input

- `sceneId`: required composition/scene identifier.
- Optional `times` (`-t, --times <time...>`): frame indices (`0f`, `45f`) or timestamps (`00:01.5`).
- Optional `sampleCount` (`--sample-count 2..64`) samples the workarea evenly and cannot be combined with `times`.
- Optional `resolution` (`--resolution 360|540|720|1080`), `format` (`--format png|jpeg|webp`), `quality` (`--quality 0..1`), `separate` (`-S, --separate`), `perSheet` (`--per-sheet <n>`), `output` (`-o, --output <dir>`), and `timeout` (`--timeout <ms>`).

## Tool Contract

```sh
orbital capture <sceneId> [-t <time...>] [--sample-count <n>] [-S] [--per-sheet <n>] [--resolution 360|540|720|1080] [--format png|jpeg|webp] [--quality <0..1>] [-o <dir>] [--timeout <ms>] --json
```

- Uses `@orbital/dapi` `capture` schema and `CliEnvelope` v1.
- Use `--resolution 360` for fast agent layout checks, `540` for motion review, `720` for normal review, and `1080` for detailed inspection. The default remains `720`.
- Use `--sample-count 8` for a quick representative pass across a long scene. Standalone captures can use JPEG or WebP to reduce transfer size. Contact sheets remain PNG for stable composition and compatibility.
- Prefer capture for visual QA. It renders only requested frames and avoids a full video encode.
- Exit codes:
  - `0` (`ok`): frames/sheets written cleanly with deterministic `hash` values when available.
  - `2` (`input_error`): invalid arguments, bad `--per-sheet`, or invalid `--timeout`.
  - `3` (`render_error`): capture/readiness failure, app not running, or timeout (`TIMEOUT`).
  - `4` (`cancelled`): aborted via `SIGINT`/`SIGTERM` or `AbortSignal` (`CANCELLED`).

## Output Schema

```json
{
  "schemaVersion": 1,
  "command": "capture",
  "status": "ok",
  "exitCode": 0,
  "data": [
    {
      "timecode": "0f",
      "path": "/tmp/captures/0f.png",
      "hash": "sha256:e3b0c44298fc1c149afbf4c8996fb924..."
    }
  ]
}
```

## Verification

- `exitCode === 0` and every requested timecode returned a readable PNG path.
- Inspect the captured PNG(s) visually (layout, typography, legibility, alignment, color tokens against `FRAME.md`, and absence of black/corrupt frames).
- For regression-sensitive scenes, compare `hash` against `golden-frames.json`.

## Recovery

- Exit `2` (`INVALID_INPUT` / `INVALID_TIMEOUT`): fix `--times`, `--per-sheet`, or `--timeout` syntax per `error.remediation`.
- Exit `3` (`RENDER_ERROR` / `TIMEOUT` / `APP_NOT_RUNNING`): run `orbital check <sceneId> --json` to diagnose asset/font readiness, ensure the app is open, or increase `--timeout`.
- Exit `4` (`CANCELLED`): re-run `orbital capture` when ready.

## User Confirmation Required

- None for capturing temporary inspection frames.
- Ask the user before overwriting committed golden fixtures (`golden-frames.json`) when a frame hash changes unexpectedly.
