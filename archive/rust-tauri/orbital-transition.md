# Orbital Studio desktop transition

| Build | macOS app bundle | Bundle ID | CLI and MCP registration key | Private BYOK root suffix |
| --- | --- | --- | --- | --- |
| Orbital Studio | `Orbital Studio Tauri 2.app` | `studio.orbital.editor` | `orbital` | `orb-editor` |
| Packaged smoke | `Orbital Studio Tauri 2 Smoke.app` | `studio.orbital.editor.smoke` | `orbital-smoke` | `orb-editor-test` |
| Legacy Electron cutover build | `Diffusion Studio.app` | `studio.diffusion.editor` | `diffusion` (CLI alias `dapi`) | `orb-editor-cut` |

Orbital uses its own application data and MCP discovery under `~/Library/Application Support/studio.orbital.editor`. Existing JSX projects and their legacy imports remain readable. The default launch and first run do not import old profiles. The opt-in `--cutover` build is staged separately and reserves the historical Electron bundle ID, app filename and callback scheme.

Keep the new bundle in its build directory during verification. The previous Tauri 2 release can have the same app filename and claims the same `orbital-tauri2://` scheme. An old CLI symlink or agent entry can also point into that filename. Confirm the installed paths and registration targets before a future installation, and rehearse with one Tauri 2 version active at a time. The default and smoke Keychain services still use the previous Tauri 2 names. Bundle ID and socket isolation do not isolate those credentials. Gate installation on a separately approved credential isolation decision and rehearsal.

## Before either migration

1. Obtain explicit approval for a real-profile rehearsal. Rehearse first with disposable profiles, no paid provider calls, and the old and new apps closed during backup and restore. Keep verified backups of the old binary, profile, agent settings, CLI links and affected project folders. Record paths, versions and bundle IDs before making changes.
2. Verify the offline packaged bundle and desktop parity, including project reopening and export, MCP schemas, private BYOK isolation and provider re-entry. Complete production auth and checkout, the signed updater upgrade and recovery test, and the macOS signing, notarization, stapling and clean-machine checks before replacing an installed app. The M5.00-Tauri hold remains in effect.
3. Use a fresh destination for rehearsals. Verify the allowlisted records and Recent paths against the backup. Keep project files in their existing locations and test copies before editing originals. Install new CLI links or reconnect agents by explicit selection. Leave customized legacy registrations available for rollback.
4. For a future transfer, keep a private manifest that records the origin, source build, destination, and each approved relative path with its size and SHA-256 checksum. Verify the bytes against it before finalizing and after recovery. The current Electron fixture validates supported formats and compares snapshot files byte for byte on repeat prepare. It has no checksum manifest. Keep the origin-specific manifests separate.

## Electron profile

The Electron origin is `studio.diffusion.editor`. Its existing `--electron-migration prepare`, `install` and `rollback` flow is a cutover fixture. The path into `studio.orbital.editor` requires separate approval and rehearsal.

Prepare publishes `migration-v1` under private staging via an atomic rename that refuses replacement. Repeat prepare reports a duplicate for identical output or relative conflicts when the snapshot differs. Install builds a sibling scratch directory and atomically renames it to a destination path that must be absent. After interruption, check whether the final path exists before retrying. An orphaned scratch directory is unpublished and is not resumed. Preserve conflicting files for review and use fresh staging or a fresh destination if needed.

| Data | Electron fixture policy |
| --- | --- |
| AI mode, Recent, agent selection | Validate allowlisted handoffs. Agent IDs require explicit reconnection. Existing agent configs and registrations stay in place until selected. |
| Chats and drafts | Carry supported local history with resume metadata removed. Validate and archive supported draft files during prepare, then install them from the backup. Review omissions before launch. |
| Paid recovery entries | Archive validated records for review. Keep them out of the installed profile to avoid replaying paid jobs. |
| Credentials and runtime state | Require credential re-entry when a vault is present. Exclude vault contents, sessions, browser state and sockets from the handoff. |

For rollback, close the new app and preserve any projects changed since the backup. The cutover fixture uses per-agent MCP journals to identify registrations that need restoration. If MCP restoration fails partway, the installed profile stays in place. Reconcile any conflicting registration from the saved config and retry the remaining journals. Once restoration succeeds, rollback atomically retains the profile under its sibling `.rollback` name. An existing retained profile blocks rollback before MCP changes. Restore the recorded app, CLI links and profile as needed, then verify Recent, a copied project and the agent connection in a separately approved rehearsal.

## Previous Tauri 2 profile

Use a closed copy of `studio.diffusion.orbital.tauri2` as a distinct origin in a separate rehearsal. The Electron fixture provides no importer for this origin. Start Orbital with fresh application data and reopen copied projects from their existing JSX and asset layout. Inventory settings, Recent and chat state and approve each file after validating format compatibility. Exclude MCP discovery files, sockets, session and browser state, pending jobs, and credential records from any file copy. Resolve the shared Keychain service separately before enabling providers. For any future importer, stage the approved files beside the fresh destination, verify the manifest, and record pending registration changes in a recovery journal before atomic publication.

For rollback, close Orbital and retain its profile and post-transition project edits. Restore the previous Tauri 2 bundle to its recorded path, repoint its saved `diffusion-tauri2` and `dapi-tauri2` links if needed, and restore its MCP registration from the saved config. Verify the old profile can reopen a test copy and that agents reach the restored executable.

Retire the Electron source only after both rehearsals, production distribution gates, and extraction of Electron-hosted code that Tauri still imports. Switch the release workflow and distribution feeds before removing the fallback.
