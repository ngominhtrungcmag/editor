# Implementation Plan: Orbital Project File

## V2 — Primary document inside the project

1. Resolve `.orbital` first; import package metadata only on migration. Keep version 1 links readable and drafts private.
2. Share identity, relative entry, settings and manifest lookup across main, renderer, Recent and CLI. Keep authored scenes in source.
3. Flush edits on Save. Give Save As, Duplicate and Collect independent identities. Preserve external links on Save As, copy linked library files on Collect, and offer Relink on missing files.
4. Check invalid documents, duplicate file names, concurrent writes, migration, watcher behavior, copies and moves. Verify the packaged Beta with an isolated profile.

## V1 baseline (`d9abb5bd`, superseded by V2 above)

Source spec: `SPEC-project-file.md`

## Overview

Add a lightweight `.orbital` JSON descriptor that points to an existing project
folder. The main process owns descriptor parsing, validation and filesystem
access. The renderer calls typed IPC for menu opens and navigation. Electron
packaging registers the descriptor extension for the current release channel.

## Architecture Decisions

- Keep the project folder as the source of truth; the descriptor contains only
  `version` and `projectPath`.
- Resolve relative paths from the descriptor's parent directory and reject
  malformed or missing targets before changing the current project.
- Create `<project-folder-name>.orbital` beside a folder only when that exact
  path does not already exist. Never overwrite a user-owned descriptor.
- Handle OS launches in the main process before `ready` where necessary, then
  route the project path through the existing renderer URL navigation.
- Use the existing single-instance lock so Finder/Explorer launches reuse the
  running app.

## Task List

### Phase 1: Descriptor foundation

- [x] Task 1: Add descriptor format helpers and tests.
- [x] Task 2: Add typed IPC and main-process project file picker/open handler.

### Checkpoint: Foundation

- [x] Descriptor unit/integration tests pass.
- [x] Desktop type check passes.

### Phase 2: User entry points

- [x] Task 3: Add File > Open project file command and renderer navigation.
- [x] Task 4: Handle `.orbital` launch arguments and single-instance forwarding.
- [x] Task 5: Register `.orbital` file association in Electron packaging.

### Checkpoint: User entry points

- [x] Menu and OS launch flows route to the same project resolver.
- [x] No current project is changed when descriptor validation fails.

### Phase 3: Drop and migration

- [x] Task 6: Add drag-and-drop support for `.orbital` files.
- [x] Task 7: Auto-create a descriptor beside projects opened from folders.
- [x] Task 8: Add focused regression coverage and update project docs.

### Checkpoint: Complete

- [x] Focused tests, workspace checks, lint and desktop build pass.
- [x] Isolated macOS Beta smoke: Launch Services with explicit app, startup and
  second instance, drag/drop, Recent, folder migration, menu and shortcut with
  a simulated picker response, invalid JSON preserving the current project.
- [ ] Verify default app selection and Explorer double-click on Windows hardware.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| macOS delivers file opens before Electron `ready` | High | Register `open-file` early and queue paths until the app is ready. |
| Windows passes unrelated launch flags in `argv` | High | Select only existing `.orbital` paths from launch arguments. |
| Descriptor points to a deleted or moved folder | Medium | Validate before navigation and show a native error without changing state. |
| Existing descriptor belongs to another project | Medium | Never overwrite it during folder migration. |
| Beta and Stable file associations overlap | High | Keep channel-specific product metadata and existing bundle separation. |

## Verification

- `npm run test --workspace=@orbital/desktop`
- `npm run check --workspaces --if-present`
- `npm run lint`
- `npm run build:desktop`
