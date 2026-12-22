---
name: orbital-editor
description: >-
  Understand, generate, and edit footage with Orbital Studio: analyze
  video/audio/images, generate them with AI, and compose video compositions.
  Use for any media analysis, media generation, or video editing task.
---

This is the Orbital Studio project fork of the upstream editor skill. The installed application is channel-specific. Beta is `Orbital Studio Beta` with bundle id `studio.diffusion.editor.beta`, protocol `diffusion-beta`, and profile `Orbital Studio Beta`. Stable is `Orbital Studio` with bundle id `studio.diffusion.editor`, protocol `diffusion`, and profile `Orbital Studio`. Keep these channels isolated.

The authoritative docs are inside the active Orbital app bundle at `Orbital Studio Beta.app/Contents/Resources/docs` or `Orbital Studio.app/Contents/Resources/docs`. In this repository, use `docs/skills/editor.md` during development. Start with `skills/editor.md` and follow it for the rest of the session. It links to the tool and JSX reference, guides, runnable examples, and the brand kit.

Use the `orbital` CLI or the connected Orbital MCP tools. The packaged binary is under `Contents/Resources/cli/bin/dapi`, and the compatibility command is `dapi`. `orbital <command> --help` lists the current options. Use `orbital capture --resolution 360` for fast visual checks, `orbital render --preset preview` for a quick encoded review, `--preset draft` for timing and audio review, and the default or `--preset final` only for the requested deliverable.

Work with the app in the background (`orbital open --background <dir>`), then show the result with the Orbital window tool. Run `orbital check` before capture. Use the production loop `check -> capture -> inspect -> draft -> final` and keep output resolution, preset, hashes, and remaining verification gates in the agent handoff.

Don't open a `<dir>` in a cloud-synced folder (iCloud Drive, including a synced Desktop or Documents, Dropbox, OneDrive, Google Drive). Sync clients evict media to placeholders, upload half-written renders and leave conflict copies. Use a local folder outside the synced tree.

If `orbital`, `dapi`, or the app is missing, read [installation.md](references/installation.md). Do not install or replace a Stable app while testing Beta.
