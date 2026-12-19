# Track C0-C3 local evidence — 2026-12-18

## C0 integration reconciliation

Checkout inspected: `feat/rust-foundation` at `906a71f9` with pre-existing dirty changes. The requested commits are present in repository history but are not ancestors of this checkout:

- A5 `94770601` — `git merge-base --is-ancestor 94770601 HEAD` exit 1
- version pin `5508707d` — exit 1
- B3 `574c7e9d` — exit 1

They remain available on `oxide-track-a5`, `oxide-version-010`, and `oxide-track-b3-sidecar`, plus the integration line `oxide-integrate-b123` at `b638603b`. This is an unresolved ancestry reconciliation. No reset, cherry-pick, merge, push, or cleanup of the dirty checkout was performed.

The uncommitted `bowhead` patch for `apps/desktop-tauri2/src/bridge.rs` is preserved as `bridge-bowhead.patch` (8,576 bytes) for C1 review.

## C1 WKWebView / Save As / Export

The existing local evidence in `docs/rust-migration/evidence/m500-tauri/` records two bootstrap/preflight failures and the later dashboard-only launch. No product-bundle Save As picker, scoped grant, reopen/hash, or real WKWebView export was accepted. DAPI payload handling remains bounded by the existing 4 MiB transfer contract. Under the two-round rule this stays HOLD and no blind GUI rerun was attempted.

## C2 benchmark and offline reproducibility

A reproducible M8.02 measurement set is not claimable from this dirty checkout. No new cold-start, idle-RSS, edit/reload p95, peak process-tree RSS, or bundle-size pair was accepted. Existing S19 and P2 evidence remains historical/local only.

`npm cache ls 'nanoid*'` confirms the cache contains `nanoid-6.0.1.tgz`; the earlier `ENOTCACHED` failure therefore cannot be reproduced from this cache state without a clean isolated install. No dependency tree was mutated.

## C3 workflow and licensing audit

`rust-pilot.yml` still invokes Electron for its packaged smoke (`node_modules/.bin/electron scripts/rust/smoke.cjs`). Release and Windows workflows still target the Electron package. The checked source tree has no tracked FFmpeg/GPL bundle reference in `apps/`, `packages/`, or `.github/`; this is a source-level scan, not a generated-bundle SBOM.

## Commands

- `git log --oneline --decorate --graph --all`
- `git merge-base --is-ancestor <sha> HEAD`
- `git diff --check -- docs/rust-migration`
- `npm cache ls 'nanoid*'`
- `git grep -n -i electron -- .github/workflows/{rust-pilot,release,build-windows}.yml`
- `git grep -n -i -E 'ffmpeg|GPL' -- apps packages .github`

## Local verification

- `git diff --check -- docs/rust-migration` — PASS (exit 0)
- `(cd apps/desktop-tauri2 && cargo fmt --all -- --check)` — PASS (exit 0)
- `(cd apps/desktop-tauri2 && cargo test --locked)` — PASS, 206 passed, 2 ignored, 0 failed

These are local checks only. They do not close the bootstrap, benchmark, ancestry, workflow, signing, or release gates.
