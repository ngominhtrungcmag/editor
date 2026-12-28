# Orbital Project File Tasks

## V2

- [x] Store the main document inside the project and migrate legacy folders and shortcuts.
- [x] Use document metadata for open, compile, rename, config, library, move and Recent.
- [x] Flush edits on Save, support Save As, collect linked media and offer Relink.
- [x] Test invalid documents, concurrent migration, settings updates, copying, missing media and watcher suppression.
- [ ] Verify file association and default app selection on a Windows installation.

## V1 baseline (`d9abb5bd`)

- [x] Task 1: Add descriptor format helpers and tests.
  - Acceptance: valid relative/absolute descriptors resolve; malformed JSON,
    unsupported versions and missing targets are rejected.
  - Verify: focused project-file tests.

- [x] Task 2: Add typed IPC and main-process project file picker/open handler.
  - Acceptance: native file picker selects `.orbital`; main resolves and opens
    the target project through one handler.
  - Verify: desktop type check and focused tests.

- [x] Task 3: Add File > Open project file command and renderer navigation.
  - Acceptance: File > Open uses the descriptor picker and navigates to the
    resolved project; existing folder picker remains available where needed.
  - Verify: web type check and menu command tests/review.

- [x] Task 4: Handle `.orbital` launch arguments and single-instance forwarding.
  - Acceptance: cold launch and second-instance launch open the descriptor;
    unrelated arguments are ignored.
  - Verify: launch routing tests.

- [x] Task 5: Register `.orbital` file association in Electron packaging.
  - Acceptance: Beta and Stable package metadata declare the extension while
    retaining separate channel identities.
  - Verify: forge config type check.

- [x] Task 6: Add drag-and-drop support for `.orbital` files.
  - Acceptance: dropping a descriptor onto the app opens it; media drops keep
    their existing behavior inside the canvas.
  - Verify: web type check and manual smoke.

- [x] Task 7: Auto-create a descriptor beside projects opened from folders.
  - Acceptance: a missing sibling descriptor is created once; existing files
    are never overwritten.
  - Verify: project migration tests.

- [x] Task 8: Add focused regression coverage and update project docs.
  - Acceptance: all success criteria have automated coverage where practical;
    user-facing project structure docs describe `.orbital`.
  - Verify: full checks and desktop build.

## Checkpoints

- [x] Foundation complete.
- [x] User entry points complete.
- [x] Drop and migration complete.
