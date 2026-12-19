# Parallel Rust desktop Tauri 2
## Triage
- Workstream: code
- Risk: high — local file IPC, credentials and navigation
- Complexity: high — native runtime, renderer and packaging
- Needs human: no — user confirmed independent copy and workers
- squad-route: not configured
## Goal
Fully copy desktop sources to apps/desktop-tauri2 and make a usable independent Tauri 2 Rust app matching existing workflows. Preserve all v3 sources, data, dependencies and commands.
## Findings
- apps/desktop-tauri/Cargo.toml:15,30-32 and package.json:32 pin v3 alpha.
- apps/desktop-tauri/src/main.rs:29,114,176 uses CEF origin and hooks. src/bridge.rs:675,838 needs document handshake and invoke. src/diagnostics.rs:120 uses CEF capture. src/services.rs:15 and sidecar/chat.ts:10 validate origin.
- scripts/tauri/launch.mjs:11,30 hardcode staging. apps/web/src/lib/bootstrap.ts:8 waits for native. packages/runtime/src/media/html.ts:5 depends on canvas support.
## Perspectives
- Principal engineer: copy sources only, isolate identity, discovery and output. Restrict privileged IPC to packaged main. No relaxed trust checks.
- Engineering manager: one sequential in-place editor because untracked source and local dependencies are missing in worktrees. Remove new version only for rollback and revert scoped script additions.
- Technical lead: use stable v2 Wry, separate CLI, preserve Rust services, native crates, sidecars, shared web contract.
- QA/QC: test origin denial, project lifecycle, packaging, boot, media and diagnostics on macOS.
- End user: keep existing commands and give v2 named scripts, working editor and clear feature errors.
## Decisions
- Use distinct v2 Keychain service and private BYOK socket in both Rust and sidecar. Verify simultaneous v2/v3 isolation with synthetic identities or packaged apps, never edit actual credentials.
- Add WKWebView-compatible HTML paint path through v2-only Vite adapter inside scripts/tauri2 or apps/desktop-tauri2, retaining shared renderer unchanged. Test htmlPaint preview and export pixel content in packaged app, no silently blank layers.
- Independent source copy including native crates, sidecar, capabilities, tests. Exclude generated artifacts, symlinked dependencies, secrets, caches and build trees. No references back to v3 host. Keep shared monorepo web and Rust libraries.
- Separate app identity and local data, avoid stealing auth URLs. Preserve capabilities, CSP, callbacks, logs and screenshots. Check platform specific rendering and export. No changes to user projects, no commits.
## Tasks
- dev-clean-tauri-two (codex strong, dev): clean only verified session-generated outputs, keep production bundle. Files: apps/desktop-tauri2/target, apps/desktop-tauri2/gen, apps/desktop-tauri2/web, apps/desktop-tauri2/.*.bun-build, ./-, .squad/plans/tauri2-shot.jpg. Depends on: dev-tauri-two.
- scout-tauri-two (codex fast, scout): low risk read-only mapping, complete. Depends on: none.
- review-tauri-two-plan (codex strong, reviewer): review this file for blockers. Depends on: scout-tauri-two.
- dev-tauri-two (codex strong, dev): implement and test full independent host. Files: apps/desktop-tauri2, scripts/tauri2, package.json, package-lock.json. Depends on: review-tauri-two-plan.
- review-tauri-two-app (codex strong, reviewer): inspect actual v2 code and test evidence for parity and security. Depends on: dev-tauri-two.
- All use gpt-6.2-sol default profile, strong for high complexity and security.
## Acceptance
- Require isolated BYOK service/socket tests and packaged htmlPaint pixel checks as above.
- Run node --test scripts/tauri/launch.test.mjs scripts/tauri2/launch.test.mjs and cargo test --locked --manifest-path apps/desktop-tauri2/Cargo.toml. Check v2 dependency tree excludes CEF.
- npm run build:desktop:tauri2 and npm run make:tauri2. Smoke actual packaged UI, create/reopen temporary project, import, preview, edit, export, close, IPC and sidecars, verify no writes to original host. Document any gaps and address regression failures. Clean session-only build outputs after verification.
## Approvals
None for commit or push.
## Manual ops
Manager runs local packaged smoke after worker socket and GUI restrictions.
## Follow-up: packaged test
- Require disposable smoke-only Keychain service and BYOK socket namespace separate from both v2 and v3. Verify Rust and sidecar agree using synthetic tests. Never access actual saved credentials.
- Resolve review-tauri-two-app findings by isolating CLI and MCP registration names, covering 4K, CSS pseudo elements and cache recovery. Fix test failure before audio approval. Smoke-only bundle with separate identifiers, private temp home and real permission prompts. Production boot and clean close verified separately.
- dev-tauri-two owns scripts/tauri2 and apps/desktop-tauri2. Provide executable local smoke for actual app using isolated temporary data, run by manager. Verify packaged editor boot and plan workflow, report clear errors. No privileged production hooks.
