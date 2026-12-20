# `/orbital-compose` — Orbital Source Composition Authoring

Authors and edits JSX/TSX Orbital compositions (`index.tsx` / `index.ts`) using deterministic frame-driven animation, `assets.yml` / `assets/` library paths, `@inspect` props, and `FRAME.md` design tokens.

## Trigger

- User invokes `/orbital-compose` or asks to build, modify, or refactor a composition's JSX/TSX layout, timing, motion, or props.

## Input

- `projectDir`: Orbital project folder containing `index.tsx` (or `index.ts` / `index.jsx` / `index.js`), `assets.yml`, and optional `FRAME.md` or `docs/brand/FRAME.md`.
- `brief`: visual, pacing, and structural requirements for the composition.
- Optional `inputProps` JSON schema or `@inspect` control list.

## Tool Contract

1. `orbital context --json` — read open project path, playhead, and composition metadata.
2. Edit source files (`index.tsx`, `assets.yml`, etc.) following deterministic composition rules:
   - Drive all motion from `frameIndex` / `fps` (never `Date.now()`, `Math.random()`, or wall-clock `requestAnimationFrame`).
   - Wrap clips in `<sequence>` with explicit `start` and positive integer frame durations.
   - Reference library media from `assets/` / `assets.yml` (never unverified external URLs).
   - Follow `FRAME.md` / `docs/brand/FRAME.md` tokens when present, or the house style fallback.
   - Hoist configurable look/copy values as top-level `@inspect` constants or `inputProps`.
3. `orbital check <sceneId> --json` — verify composition contract, asset references, and font preflight.
4. `orbital capture <sceneId> -t <times...> --json` — verify visual frames after edits.

CLI exit codes respected by this workflow:
- `0`: success
- `2`: invalid CLI input (`INVALID_INPUT`, `INVALID_PROPS_JSON`)
- `3`: composition check or render failure (`CHECK_FAILED`, `RENDER_ERROR`, `TIMEOUT`)
- `4`: cancelled (`CANCELLED`)

## Output Schema

Returns `CliEnvelope` v1 (`schemaVersion: 1`) from verification calls alongside the edit summary:

```json
{
  "schemaVersion": 1,
  "command": "check",
  "status": "ok",
  "exitCode": 0,
  "data": {
    "changedFiles": ["index.tsx"],
    "entryFile": "index.tsx",
    "revision": 2,
    "issues": []
  }
}
```

## Verification

- `orbital check <sceneId> --json` returns `exitCode: 0` with no `error`-severity issues.
- `orbital capture <sceneId> --json` confirms key frames (intro, mid-motion, outro) match the brief and `FRAME.md` without overlap, clipping, or blank frames.
- Compile/save alone is not treated as complete without visual frame inspection.

## Recovery

- `INVALID_TRACK_REF` / `ITEM_OVERLAP` / `INVALID_TIMING`: fix `<sequence>` `start` and integer `durationInFrames` values.
- `INVALID_ASSET_REF` / `FONT_UNAVAILABLE`: ensure asset exists in `assets/` and `assets.yml`, and declared fonts are available.
- Exit code `2` / `3` / `4`: inspect `error.remediation` in the `CliEnvelope` and resolve before re-running `check` and `capture`.

## User Confirmation Required

- Before deleting or replacing existing user-authored scenes/assets in `index.tsx` or `assets/`.
- Before adding external/networked assets or switching away from project `FRAME.md` brand tokens.
