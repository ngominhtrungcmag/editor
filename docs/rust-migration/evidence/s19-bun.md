# S19 local macOS 14 packaging verification

17 December 2026. The local packaging blocker is resolved on arm64. Both standard bundles pass ad hoc preflight with a macOS 14.0 plist and every Mach-O slice at or below 14.0. S19 is closed for local arm64 packaging. Runtime on macOS 14 and Intel build and runtime verification remain pending before distribution. [Deferred pre-distribution checklist](../STATUS.md#deferred-pre-distribution-checklist)

The source was the dirty `feat/rust-foundation` worktree at `536b411e070deb049fa416814e8cce23ca9bcdf1`. The manager ran the matrix on a private copy at `/private/tmp/s19.5g6y4acg` on arm64 macOS 27.4 (26D5036g), SDK 27.3, Node 26.15.0, and Rust/Cargo 1.100.1. The source manifest SHA-256 is `376f44495d85ca290b9fa0983a69be4e21b41bf3fb0944cbfd3427c7e074be0f`. The SHA-256 of `git ls-files -s` remained `de559bff680334add117a6bbef2f372bf1185e8db5d0b212685ece392ce2a2ca`. [Final source manifest](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/source.volume.sha256) · [Final index digest](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/index-final.sha256)

## Bun provenance and offline cache

The manager independently matched both official Bun 1.4.5 ZIPs against the release checksum list before reading their executables with Python `zipfile`. Both executable digests and Mach-O headers were checked, with macOS platform, minOS 13.0 and SDK 26.5 on each architecture. The offline proof rechecked the copied executable digests, architectures and deployment metadata. Execution and app packaging ran on arm64. [Official checksum list](https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/SHASUMS256.txt) · [Manager sign-off](../../../.squad/plans/s19-bun.md) · [Pin inspection](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/bun-pin.log)

| ZIP | ZIP SHA-256 | Executable SHA-256 | Executable logical bytes |
| --- | --- | --- | ---: |
| [bun-darwin-aarch64.zip](https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-aarch64.zip) | `b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10` | `e2984124f1514e1e6bbda20adedbf07a02c443c6a5828853a15c7c7abf78e19f` | 88,661,024 |
| [bun-darwin-x64.zip](https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-x64.zip) | `a4972e778cce4b6a194d7d289f326aa61576d71d80b7a53e9da2f3739566e5fd` | `88f97645b270aef20f9f9442f1658461cab3e7128e658af4615144e3396f084a` | 98,251,056 |

The launcher uses the same pinned compiler for the agent host and the esbuild-generated CLI in every mode. Both compile calls disable Bun's dotenv and bunfig autoload. The resolver caches by version and Node architecture under `${XDG_CACHE_HOME:-$HOME/Library/Caches}/orbital-tauri2-bun`. It verifies the archive before extraction and the executable before atomic publication, then checks the private cached executable on every use. The resolver checks each directory from the filesystem root to the version cache. It rejects symlinks, owners other than root or the current user, group or world writes except on root-owned sticky ancestors above the cache root, and macOS ACL grants. The Bun cache base and version directories must be private and owned by the current user. The cache root and private cache directories must be on the macOS startup data volume. The resolver rejects cache roots containing a colon before use because Cargo receives the pinned Bun directory through the colon-delimited `PATH`. A bad cache fails closed. A cache miss with `ORBITAL_TAURI2_BUN_OFFLINE=1` exits with an error. Node tests exercise off-volume roots, colon-containing roots, writable roots and ancestors, ACL grants and deny-only ACLs, interrupted installation, symlinks, bad bytes and an executable planted on `PATH`. [Resolver](../../../scripts/tauri2/pinned-bun.mjs) · [Node results](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/node.log)

```sh
node scripts/tauri2/pinned-bun.mjs
ORBITAL_TAURI2_BUN_OFFLINE=1 node scripts/tauri2/pinned-bun.mjs -- --version
```

The recorded rebuild used prewarmed cache entries copied into the private stage and `ORBITAL_TAURI2_BUN_OFFLINE=1`. The fixture-only `PATH` resolved `/private/tmp/s19.5g6y4acg/bin/bun` to `/private/tmp/s19.5g6y4acg/cache/orbital-tauri2-bun/v1.4.5-arm64/bun`. The resolver produced that same path with the arm64 digest above and version 1.4.5. The pin assertion ran in the build policy before Bun-dependent matrix steps, including Cargo subprocesses and the GUI fixture build. [Resolution command and output](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/bun-resolution.log)

## Bundle inspection

The historical arm64 make bundle used Homebrew Bun 1.4.5 and failed preflight (exit 1). The current standard make and smoke bundles each passed (exit 0), using `--smoke` for the smoke identity. The measurement used `lipo -archs` and `otool -arch arm64 -hv -l` on each executable. App sizes are sums of logical regular-file bytes, counting each inode once. [Historical baseline](../../../.squad/plans/mac-parity-roadmap.md#bàn-giao-macos--17122026--kiểm-tra-sau-parity-dec17-m2) · [Make inspection](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/make-mach-o.log) · [Smoke inspection](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/smoke-mach-o.log)

| Item | Historical make minOS | S19 minOS, both bundles | Make logical bytes | Smoke logical bytes |
| --- | ---: | ---: | ---: | ---: |
| App plist | 10.13 | 14.0 | 218,733,549 | 218,743,983 |
| Rust desktop host | 11.0 | 14.0 | 36,775,472 | 36,786,192 |
| Swift `orbital-apple-ai` | 14.0 | 14.0 | 205,024 | 205,024 |
| `orbital-agent-host` | 27.0 | 13.0 | 91,498,256 | 91,498,256 |
| `orbital-cli` | 27.0 | 13.0 | 89,741,728 | 89,741,728 |

All four packaged executable SHA-256 values matched between the earlier and final offline builds for each standard bundle. [Earlier make inspection](../../../.squad/workers/s19-proof/run.dgolm163/make-mach-o.log) · [Earlier smoke inspection](../../../.squad/workers/s19-proof/run.dgolm163/smoke-mach-o.log)

The verifier enforces 14.0 in the plist, a 14.0 ceiling on architecture overrides and executable slices, and each slice's effective plist minimum. Negative tests cover the agent host and CLI. The standard bundle IDs were `studio.diffusion.orbital.tauri2` and `studio.diffusion.orbital.tauri2.smoke`. [Make preflight](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/make-verify.log) · [Smoke preflight](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/smoke-verify.log)

## P2 matrix and GUI smoke

The final retry ran all 19 steps together after the startup data volume and colon guards were added. The archived P2 workflow used short private temp paths, `umask 022`, isolated homes and dependency caches, and Seatbelt network denial with loopback and Unix socket fixtures. GUI used a separate app identity, isolated profile, mock vault, disabled updater and owned-window observer. The final run directory records each step's exit status, exact command and log. [Final status](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/status.tsv) · [GUI build command](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/gui-build.command) · [GUI smoke command](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/gui-smoke.command)

```sh
# Final proof entry point from the repository root
.squad/workers/s19-proof/retry /private/tmp/s19.5g6y4acg --final

# Matrix bodies from the staged source, except Git checks on the original tree
git diff --check && git diff --cached --check
npm exec --workspace=@diffusionstudio/web -- tsc -b
npm exec --workspace=@diffusionstudio/web -- vite build --config "$PWD/scripts/tauri2/vite.config.ts" --mode tauri --base=./ --outDir=../desktop-tauri2/web
cargo test --locked --manifest-path apps/desktop-tauri2/Cargo.toml
cargo check --release --features custom-protocol --manifest-path apps/desktop-tauri2/Cargo.toml
node --test scripts/tauri2/*.test.mjs
bun test scripts/tauri2/*.test.ts
npm run test --workspace=@diffusionstudio/web
npm run test --workspace=@diffusionstudio/agent-chat
node scripts/tauri2/launch.mjs make
node scripts/tauri2/launch.mjs smoke
node scripts/tauri2/verify-bundle.mjs 'apps/desktop-tauri2/target/release/bundle/macos/Orbital Studio Tauri 2.app'
node scripts/tauri2/verify-bundle.mjs 'apps/desktop-tauri2/target/smoke/release/bundle/macos/Orbital Studio Tauri 2 Smoke.app' --smoke
```

All 19 steps exited 0. **650 tests passed, with four ignored or skipped.** Cargo passed 194 (173 host, 19 migration, two compiler), with two ignored for the writable second-volume fixture `P0_TEST_VOLUME`. Node passed 45, with two skipped for the installed English voice/transcription model and the pre-macOS-26 branch. Bun passed 25, web 318 and Agent Chat 68. The suites exercised the compiled chat host (authorization, streaming, reconnect, cancellation and shutdown), both compiled CLI aliases and MCP calls, denial of TCP BYOK, private BYOK socket behavior and mock vault paths. [Cargo](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/cargo-test.log) · [Node](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/node.log) · [Bun](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/bun.log)

The GUI preflight passed its isolation and preference canaries. Packaged renderer and MCP readiness, project creation, persisted edits, reopen, audio import, MP4 export, offline and realtime pixels, window hide/reopen and clean shutdown passed. The trace records `"smoke": 0` and an empty `ownedSurvivors` list. The separate GUI fixture was 218,615,208 logical bytes. Its fixture patch SHA-256 is `fd02b5adebb0e46df5f3c1c6bed3cadae9d9aedbfb4c257206685f2163ece93f`. [Smoke log](../../../.squad/workers/s19-proof/run.dgolm163/run-r7yr79y8/smoke.log) · [Raw trace](../../../.squad/workers/s19-proof/run.dgolm163/run-r7yr79y8/raw.jsonl)

The sandbox denied some `xcrun` temporary cache writes during tests and builds. The denials were nonfatal. [Node log](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/node.log) · [Make build log](../../../.squad/workers/s19-proof/run.dgolm163/test-retry.l4uhro9t/make-build.log)

## Earlier failures

The final retry passed the full matrix in a single run after the cache ancestry, startup data volume and colon checks.

| Run | Recorded failure and continuation |
| --- | --- |
| `run.g0o5mzi_` | Initial offline gate passed, then Bun resolution exited 1 with Node aborting during initialization. The subsequent standard run passed pin resolution. |
| `run.dgolm163` | Cargo exited 101 after two single-instance tests were denied `/tmp/.tmp*` creation. Node exited 1 after a DAPI temp-path denial and Apple upscale `SIGABRT`. Bun exited 1 with seven temp-path denials. GUI preparation exited 1 at the observer diff assertion. The standard make and smoke build and verification commands passed in this run. |
| `test-retry.26f36jge` | Retry preflight exited 1 with a denied `/tmp/.tmp` fixture. After fixture-specific temp rules were corrected, the retry preflight passed and the full Cargo, Node and Bun suites passed in `test-retry.5xypcm9f`. |
| `test-retry.ixzyn0_s` | GUI fixture build exited 0. The first driver invocation exited 1 after resolving `gui-identity` in the wrong directory. The corrected manager invocation passed isolation and smoke in `run-b2wsmy8x`. |

The final GUI evidence includes `smoke.log`, `raw.jsonl`, `runtime.sb` and `runtime-path`. [Final GUI run records](../../../.squad/workers/s19-proof/run.dgolm163/run-r7yr79y8)

## CI and rollout

The checked-in Rust pilot, macOS release and Windows packaging jobs cover Electron. Tauri 2 packaging and smoke evidence is local. S20 still needs a signed upgrade and recovery on a clean VM, S28 needs approved redirects and live auth/checkout validation, and S29 needs approval and rehearsal for live migration. OAuth, checkout, telemetry and default cutover remain gated. [Rust pilot](../../../.github/workflows/rust-pilot.yml) · [macOS release](../../../.github/workflows/release.yml) · [Windows packaging](../../../.github/workflows/build-windows.yml)
