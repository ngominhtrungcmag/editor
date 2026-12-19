# Native Tauri compiler
## Triage
- Workstream: code
- Risk: high — project integrity, untrusted syntax, dependencies
- Complexity: high — Rust compiler, editor and packaging
- Needs human: no — user explicitly wants native Rust and Chromium
- squad-route: not configured
## Goal
Replace Tauri's bundled Node, Babel, esbuild and TS edit subprocess with Rust. Keep Tauri 3 CEF default and Electron fallback. Preserve working browser, project and trust contracts. No changes to other pending migrations.
## Findings
- apps/desktop-tauri/src/compiler.rs:22 sends approved snapshot to staged Node. compiler.ts:26,94,184,335 define compilation, ID stabilization, source writing, validation. apps/desktop/src/source.ts:34,161,257,362 is the source of composition, SVG, inspect and source semantics.
- apps/desktop-tauri/src/bridge.rs:750,1234,1307 and projects.rs:43,257 cover persistence and tests. packages/reconciler/src/evaluate.ts:14 and runtime.ts:41 run CJS in Chromium with shared Solid. scripts/tauri/launch.mjs:22 and tauri.conf.json:31 stage resources.
## Perspectives
- Principal engineer: separate bounded Rust subprocess, never execute source at compile time, keep parser away from webview process. Restrict code paths to approved snapshots. No host filesystem resolver.
- Engineering manager: parallel compilation and edits in own worktrees. Host integration only after both pass. Preserve prior working bundle through final test.
- Technical lead: standalone native crates use SWC AST and source spans. Maintain existing JSON boundary. Prefer shared parser versions. Host invokes same executable with private compiler mode before UI initialization.
- QA/QC: parity tests for runtime execution, IDs and unroll/remap, bad imports, malformed, oversized and hostile edits, save/reopen. Check packaged resources and release.
- End user: guest workflow, Chromium rendering, timeline and Electron fallback remain usable. No Node runtime download on Tauri launch.
## Decisions
- dev-native-wire must preflight every changed path against project grant and approved source membership, each file size, full resulting snapshot against all reopen limits before first write. Test oversized second file and oversized aggregate rejection with all original bytes intact.
- Both crates under apps/desktop-tauri with their own [workspace] and no CEF deps. dev-native-compile owns native-compile/ crate orbital-compile, pub fn compile(entry: &str, sources: &std::collections::BTreeMap<String,String>) -> Result<String,String> returns CJS. dev-native-edit owns native-edit/ crate orbital-edit, pub fn edit(sources: &std::collections::BTreeMap<String,String>, edits: serde_json::Value) -> Result<serde_json::Value,String> returns existing files/skipped/ids/unrolled. Use SWC Rust native AST, compatible dependencies and no JS process at runtime. Preserve TSX/JS/TS/JSX, module resolution, component names, IDs and Solid semantics. Include built-in contract tests comparing against trusted fixtures. Crates are path dependencies of host, use host lock for final build.
- Host owns validation, process protocol and resource limits. Child mode first on executable, no privileged startup, only bounded stdin, stdout, stderr, no execution of project JS, timeout/reaping on all failures, OS memory cap where supported. Recompile edited snapshot before writing, enforce existing checks, validate filenames. Keep Chromium subprocess flow, native dialog authorization and sandbox. Use immutable byte baseline and never modify actual user projects in tests. Remove staging, obsolete sidecar files and resources at integration. Node only permitted as build/test tooling. No commit, push or external installs. Preserve existing main changes. If snapshot missing see main checkout read-only, do not overwrite unrelated changes.
## Tasks
- review-native-plan (codex strong, reviewer): read this plan. Depends on: none.
- dev-native-compile (codex strong, dev): implement compilation and runtime parity tests. Files: apps/desktop-tauri/native-compile. Depends on: review-native-plan.
- dev-native-edit (codex strong, dev): implement AST editing and safety tests. Files: apps/desktop-tauri/native-edit. Depends on: review-native-plan.
- dev-native-wire (codex strong, dev): replace sidecar, update host build, lock, bridge and docs. Files: apps/desktop-tauri excluding owned crate sources, scripts/tauri, README.md. Depends on: dev-native-compile, dev-native-edit.
- review-native-result (codex strong, reviewer): inspect changes before each merge. Depends on: review-native-plan.
All high risk and complexity, codex gpt-6.2-sol strong default profile. scout-rust-compiler was fast read-only.
## Acceptance
- Native compile/edit crate tests, cargo test --locked --manifest-path apps/desktop-tauri/Cargo.toml, actual renderer evaluate trusted fixtures with Solid and source parity, guest release launch, npm run make, no compiler runtime assets or JS compiler process in bundle. All launcher and web tests. Retain prior bundle until replacement ready. Report limitations.
## Approvals
User authorized workers in separate worktrees. No commit or push.
## Manual ops
## Follow-up: reopen invariants
dev-native-wire owns projects.rs and tests. Exclude precisely app recovery entries from project path budget or reserve capacity for all writes before starting, retaining hierarchy bounds. Always commit shrinking sources before growing sources so any partial prefix remains within limits. Test 8192 entries plus recovery copy, and a failed second replacement at the aggregate byte boundary. Preserve recovery guarantees and prior work.
## Follow-up: sibling and barrel parity
dev-native-compile fixes unchanged reactive JSX props across siblings, rejects ambiguous star exports but permits same binding via diamond. Preserve explicit export precedence. Tests cover both review-native-result-20261214-171502 findings. Same ownership and acceptance.
## Follow-up: compiler parity
dev-native-compile fixes all four findings review-native-compile-20261214-170337 (namespaced directives, CommonJS this, equality checks, parentheses), validates missing local exports, freezes trusted legacy test oracle in place of optional sidecar. dev-native-edit fixes both findings review-native-editor-20261214-165818 (duplicate ID ambiguity, no-op move remaps). Same ownership, require regression tests and successful checks.
Local macOS app activation for smoke if necessary.
