# Blender Motion Graphics — External Renderer

Orbital Studio can use the optional [Opus 5.6 Blender Motion Graphics skill](https://github.com/Hash-7777/Opus-5.6_blender_motion_graphics_skill) for shots that need Blender's offline renderer. Orbital remains the master timeline and final compositor.

## Trigger

Use this workflow for photorealistic 3D, cloth, rigid-body physics, particles, volumetrics, or complex Blender materials. Prefer Orbital native JSX and Three.js for titles, captions, diagrams, simple 3D and editable motion graphics.

## Input

- A cloned skill directory containing `SKILL.md`, `scripts/`, `blender/` and `template/`.
- A film workspace outside cloud-synced folders.
- A brief, storyboard, target format and shot list.

Configure the skill path with `--skill-dir` or `ORBITAL_BLENDER_SKILL`. The CLI never clones or installs this skill. In the Orbital Studio UI, the user does it by pressing **Set up** in the Blender tab.

## Tool Contract

```sh
orbital blender doctor --skill-dir <skill> --json
orbital blender create <name> --where <parent> --skill-dir <skill> --json
orbital blender render <film-dir> --quality glance|small|full --skill-dir <skill> --json
```

The commands use argv-based subprocesses, never a shell command string. `doctor` only inspects dependencies. `create` copies the upstream template. `render` runs the upstream render script from the film workspace, and joins the shots of a finished `small` or `full` render into one film.

## Output Schema

Successful commands return the standard Orbital CLI envelope (`schemaVersion: 1`) and include `action`, `skillDir`, the target path, process `code`, and a bounded output tail. Exit codes are `0` success, `2` input error, `3` renderer failure, and `4` cancelled.

A rendered shot is an external media asset. Keep the Blender source as a sidecar and place the final shot under the Orbital project's `assets/`. The Orbital Studio UI registers the imported asset and inserts it at the current playhead; CLI users can reference the imported path from `index.tsx`.

## Verification

1. Run `doctor` and resolve missing dependencies only after user confirmation.
2. Render `glance` or `small` first.
3. Inspect a contact sheet or representative frames.
4. Import the accepted shot into Orbital and run Orbital `check` and `capture`.
5. Run `full` only after the preview is approved.

## Recovery

- Missing skill: pass `--skill-dir` or set `ORBITAL_BLENDER_SKILL`.
- Missing Blender/FFmpeg/Python packages: show `doctor` output; do not install silently.
- Render failure: inspect the upstream log and render the affected shot rather than the whole film.
- Long render: cancel with the normal process signal; rerun the same quality, since the upstream renderer keeps completed frames.

## User Confirmation Required

Ask before installing Blender, Python packages, FFmpeg, voice engines or model weights; recording/cloning a voice; starting a long/full render; overwriting an existing film workspace; or exporting the final video.
