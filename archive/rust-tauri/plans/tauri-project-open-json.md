## Triage

- Workstream: debug
- Risk: high
- Complexity: moderate
- Needs human: no product decision
- squad-route: not configured

## Goal

Open another project from the native desktop UI without restarting and compile approved local JSON imports in Tauri + CEF.

## Findings

- `apps/desktop-tauri/src/bridge.rs:509` bars both New and Open while a project is active.
- `apps/web/src/projects/host.ts:88` already drains pending edits before invoking the native folder picker.
- `apps/desktop-tauri/src/projects.rs:33` excludes JSON from the approved snapshot.
- `apps/desktop-tauri/native-compile/src/lib.rs:18` limits snapshot paths to JS/TS extensions. `src/modules.rs:96` resolves explicit relative paths within the supplied snapshot.

## Decisions

Revalidate the new project before switching and allow explicit local JSON imports only as data.

## Perspectives

- Principal engineer. Stage approval and validation before replacing the active project. Preserve scoped filesystem checks and clear project-scoped watch, transfer and save state on success.
- Engineering manager. Keep the patch to the two regressions. Preserve the existing active session on canceled or failed transitions.
- Technical lead. Include JSON in the approved snapshot without expanding the entry-point or editable-source allowlists. Emit JSON as data using a strict parser and safe escaping so keys such as `__proto__` retain JSON semantics.
- QA/QC. Cover canceled or rejected opens, pending edits/imports, stale handles, nested relative JSON, malformed JSON and out-of-snapshot paths.
- End user. Verify File > Open from an active editor and compile the project that imports sound-cues.json.

## Tasks

- `review-tauri-project-open-json-plan` reviews this plan before edits.
- `dev-tauri-project-switch` owns bridge and switching regressions. Confirm the recent-project entry point and align it with the explicit authorization flow if it has the same restriction.
- `dev-tauri-json-import` owns snapshot collection, native compiler and their tests. Verify existing trust, path and size validation still apply.
- `review-tauri-project-open-json-result` reviews the combined diff after implementation.
- Worker runs use Codex, gpt-6.2-sol, strong/high effort for the project authorization and data-loss boundaries. Use the default profile.

## Acceptance

- Keep root package.json solely in the package metadata field. Exclude it from JSON modules. Test Save As with a renamed project. Collect referenced relative JSON data only, enforce existing approved limits on those modules and test unused oversized JSON still opens. Keep unrelated metadata outside compilation and editing.

- Hold edit and import producer guards from final drain through picker return, init, persistence and navigation handoff. Test an edit attempted after picker return is prevented or saved to A. Release the guards on failure or cancellation.

- Require a fresh execution context before granting B authority. Stage the candidate until init/remember and navigation handoff succeed, reject pending native imports and failed edits. Bind activation to a verified new top-level CEF document or an isolated new window/process, fence stale queued IPC, and test that retained A callbacks cannot touch B. Validate path, snapshot and info after consent. Keep A usable on cancellation, denial, invalid target or failed persistence. Scope Rust and frontend changes to the necessary bridge, lifecycle and transition handlers. Do not grant access through passive recent lookups.

- Run `cargo test --manifest-path apps/desktop-tauri/native-compile/Cargo.toml` and `cargo test --manifest-path apps/desktop-tauri/Cargo.toml`.
- Smoke test in Tauri + CEF with two project folders, a canceled picker and a project importing local JSON.

## Approvals

User requested worker fixes on 2026-12-14. Run editing tasks sequentially in place because the migration tree is untracked and absent from HEAD. Review changes against the pre-edit files.

## Manual ops

## Follow-up: Rollback feedback

In bridge.rs show a native error after a failed navigation handoff rolls back to A because the old JS caller unloaded. Owner dev-tauri-project-switch. Reuse the native dialog plugin. Verify the rollback keeps A and reports the failure. Retain successful fresh-document acknowledgement and the existing rejection result. Tester cleans only newly regenerated verification assets.

Repeat both screenshot workflows in the native app and confirm behavior after the patch.

## Follow-up: Pending media edits

Track Tauri Remove Silence detection through mutation as an ongoing operation before the switch drain in apps/web/src/components/commands/remove-silence.tsx. Verify an open waits for that action, edits reach A before handoff and cancellation preserves A. Owner dev-tauri-project-switch. Tester test-tauri-open-json may prepare an isolated temporary smoke harness for manager verification. Remove only this run's generated target/fix-open-json, web output and ignored native-compile/Cargo.lock after verification.
