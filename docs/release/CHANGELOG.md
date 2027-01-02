# Orbital Studio changelog

## Unreleased

## 0.216.10

- Promoted 0.216.10-beta.1 to the Stable macOS application (local ad hoc build).

## 0.216.10-beta.1

- Blender tab: visual presets, version comparison, a render queue with pause, resume and cancel, Auto, Low load and CPU modes, and guided recovery from failed renders.
- Review a Blender session over MCP (More → Blender MCP…), read-only unless editing is enabled.
- Prototype shots with the optional BOB CLI and convert them to `.blend`.
- The tray menu marks unavailable projects and lets you retry or forget them.
- Agents installed from the ACP registry keep their launch arguments and environment.
- Added the vector-art block for gradients and stroke reveals.

## 0.216.9-beta.2

- Added downloadable TinyASR models for Vietnamese and English in Settings → Local speech.

## 0.216.9-beta.1

- Share preview memory across project windows and reduce background media work under memory or thermal pressure.
- Reuse unchanged shader textures, release replaced GPU buffers and keep the source visible during shader compilation.
- Reduce CPU use during offline export, restore audio at the first frame and align AAC playback with the selected workarea in MP4 and MOV.
- Retry unloading hidden editors after reload while requiring a fresh save confirmation.

## 0.216.8

- Promoted 0.216.8-beta.2 to the Stable macOS application.

## 0.216.8-beta.2

- Added the film production harness: a Film tab to review and approve a production, shot review backed by rendered evidence, visual reviewers, and final export verification.
- Open several projects at once, one window each, and bring them back on the next start. Each agent, chat and CLI command stays in its own project.
- Import GLB models as assets.
- Fixed playback isolation between scenes, a crash when project code throws on a frame, and the `.orbital` file icon.

## 0.216.8-beta.1

- Added a Film harness switch in Settings. Turning it off hides the Film tab and disables the production and shot tools without deleting films.
- Added six local Whisper models to Settings, with download and selection controls.
- Fixed local transcription language detection, Opus and AAC support, and BYOK mode.
- Open the `.orbital` document inside a project folder. Legacy folders and version 1 shortcuts migrate on first open.
- Save As creates an independent project. Collect Project copies linked library files and image sequences. Relink reconnects missing local files.
- Validate save destinations and draft documents before moving files. Preserve malformed legacy package metadata for recovery.
- Preserve versioned macOS framework links during local packaging.

## 0.216.7

- Promoted the latest tested Beta code to the Stable macOS application.
- Added the Orbital guide and quality-bar context to chat agents.

## 0.216.4-beta.1

- Development baseline for the next Beta feature cycle.

## 0.216.3

- Promoted the tested Beta feature set to the Stable macOS application.
- Included local Whisper speech-to-text, VoiceStudio tooling, semantic listen,
  source selection, offline sync IPC, media cache budgets, and headless DAPI
  batch rendering.

## 0.216.2-beta.2

- Added embedded local Whisper speech-to-text and VoiceStudio tooling.
- Added semantic listen, source selection, and local AI routing through DAPI.
- Added offline project sync IPC and media cache budget controls.
- Added headless DAPI batch rendering and expanded packaged CLI coverage.

## 0.216.1-beta.5

- Fixed packaged Electron runtime resources and bundle version metadata.

## 0.216.1-beta.4

- Added deterministic composition contracts, frame clocks, readiness barriers, render manifests and golden frame hashes.
- Added CompositionPlayer, timeline state, scrubber controls, undo/redo, thumbnails, captions and font preflight.
- Added Orbital CLI contracts, production loop, registry blocks, P0 skills and catalog visual regression fixtures.
- Added local-only OAuth/sync workflows and reproducible Electron packaging with startup smoke coverage.
- Added a `What's New…` dialog under the Orbital Studio application menu.
