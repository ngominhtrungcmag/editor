# Phase 2 Tauri
## Triage
- Workstream: code
- Risk: moderate
- Complexity: high
- Needs human: no
- squad-route: not configured

## Goal
Execute only M5 Phase 2 on feat/rust-foundation beb7a2d. Establish a trustworthy new baseline before evaluating any native spike.
## Findings
- docs/rust-migration/STATUS.md:107–145 Phase 1 HOLDs independent of measurement. Preserve Electron HOLD and evidence/m500 archive (overlay occlusion and AAC +69.333 ms).
- docs/rust-migration/PLAN.md:369–383 gates. apps/web/src/context/render.ts:118 uses capture.ts:55,146 and packages/encoder/src/encoder.ts:163,296,336. Background CLI still uses WKWebView. UI positioned writes and Rust staged save differ from archive OPFS.
## Perspectives
- Principal engineer: isolate test inputs and output, preserve production code and fallback.
- Engineering manager: sequential slices in place, no merge, stop on Runbook §6, two attempts per task.
- Technical lead: reuse archive probes, time actual production path. No new dependencies.
- QA/QC: require independent decoded oracle and attributed WebKit processes. Fail closed on missing evidence.
- End user: preserve all existing changes, no visible production behavior change.
## Decisions
Read local docs/rust-migration/AUTONOMOUS-RUNBOOK.md. No sudo, outside access, credentials, BYOK, network services, paid APIs, public schemas, project format changes, M4/M6/M8, GPL/non-free defaults, push, merge, commit or deletion of existing files. Preserve 64 untracked including runbook, locks and apps/desktop-tauri. Use isolated local copies. Clean only verified session-created artifacts and processes. Hard stop immediately per §6 including after two system checks. Record failed attempts, root cause evidence and controlled minimal fix before second round, rollback own unsuccessful experiments only. Keep useful repro. No PASS without §5 npm run check, npm run lint, npm test and Rust checklist when rust/ touched, fallback proof and cleanup.
## Tasks
- scout-tauri-phase2 (codex fast, scout): completed low risk inventory.
- review-phase2-plan (codex strong, reviewer): review this high complexity plan before edits.
- dev-tauri-baseline (codex strong, dev): high complexity runtime measurement after review. Own docs/rust-migration/{ADR,STATUS,BENCHMARKS}.md, docs/rust-migration/evidence/m500-tauri/ and scripts/benchmarks/m500-tauri* only. First ADR new Tauri 2 WKWebView Mediabunny campaign. Check actual capability before timed trials. Avoid production edits.
- dev-export-prep (codex strong, dev): after baseline disposition unless hard stop, independent M5.01–04 only. Own internal snapshot and capability module/tests in packages/encoder/src and M5 docs. Record existing headless path, immutable versioned job per PLAN 373, sequential TS/Solid resolution, only checked IR/media, fail whole job before writing, select single overlay AVC/AAC MP4 pilot. No native execution. Refine after baseline.
All Codex gpt-6.2-sol default profile. Review combined diff with strong reviewer. Additional plan required before conditional spike or CLI.
## Acceptance
- Require PLAN.md:485 fixture manifest with source/seed, copied TSX and asset checksums, expected capabilities before timing. Probe HTML via actual production web fallback with known contrasting HTML-only region. Verify decoded pixels in that region against expected colors and negative control. Missing layer or unsupported fallback means HOLD even if mux succeeds.
- Tauri raw under evidence/m500-tauri/ separate. Actual WebKit WebCodecs codec/container audio file output and HTML rendering. Vector 1080p, 4K footage, footage overlay AAC, Vietnamese subtitles, many layers and WhyGrain (label proxy), HTML fallback. No exclusions. Copied project open to close, compile/mount, asset load/decode, update/raster, audio prep/mix, copy/color, encode/mux, write/finalize, waits separate, no double count. Cold/warm counts, SHA/dirty state, environment, replay commands, median/p95 wall, CPU seconds, simultaneous tree RSS including associated WebKit, duration scaling. Decode verify timestamps/count, overlay and AV endpoints. Missing gates HOLD.
- M5.04a requires valid baseline and one measured hotspot with >=20% possible wall savings. M5.07a requires passing native exporter. No relaxed gates. Verify git diff --check and §5 before PASS.
## Approvals
None for HOLD. No push or merge.
## Manual ops
None.
## Follow-up: resume local capability
- Request: cho tiếp tục phát triển. Only local desktop loopback approved. Manager Node and Python direct listener checks both OK at same SHA. Earlier EPERM isolated to worker environment, preserve original evidence.
- Files: unchanged dev-tauri-baseline scope, Codex strong gpt-6.2-sol default, moderate risk high complexity. Manager may run reviewed verification commands if sandbox blocks worker.
- Acceptance: same criteria, preflight before timing. Explicit two-round rule in ADR. No approvals for external service access.
## Follow-up: independent preparation
- Request: implement only independent M5.01–04 while desktop replay awaits isolated profile. Loopback blocker cleared. No vault or GUI actions.
- Files: dev-export-prep owns packages/encoder/src/*export*job*.ts including tests and M5 docs only. Codex strong default gpt-6.2-sol high complexity moderate risk.
- Acceptance: executable internal preflight plus tests of valid synthetic pilot and fail-closed unsupported, stale and malformed inputs. No public API change or production routing. Follow §5 before PASS. Retain work as uncommitted when gates incomplete.
## Follow-up: record checks and review
- Files: dev-record-phase2 updates three M5 docs and prep.md only (low risk simple docs, Codex fast gpt-6.2-sol default). Retain existing .test.mjs per Node convention. review-phase2-final reads combined changes (high complexity, Codex strong gpt-6.2-sol default).
- Acceptance: reflect workspace checks and HOLD, review all new files.
## Follow-up: format bounds
- Request: strong reviewer found MP4 width overflow and QuickTime false positive. First fixes for these two independent bugs, no GUI trials.
- Files: dev-export-prep owns export-job.ts and export-job.test.mjs. dev-tauri-baseline owns capability Python and worker-verification.txt. Same strong Codex default high complexity context.
- Acceptance: reject 65536 and above both axes with regression tests. Validate brand and negative MOV control. Run targeted tests and review again.
