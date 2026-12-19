# M8.03 sidecar runtime protocol

baseline_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
candidate_sha: b10861cf230763abf114cb34cfe1d2dd7bd27b90
branch: codex-m8-03
platform: macOS arm64, Node 26.15.0, Bun 1.4.5
scope: apps/desktop-tauri2/sidecar/bootstrap.mjs, apps/desktop-tauri2/src/sidecar.rs, scripts/tauri2/sidecar.test.mjs
commands:
  - `node --test scripts/tauri2/sidecar.test.mjs`
  - `cargo test --manifest-path apps/desktop-tauri2/Cargo.toml sidecar::tests --locked`
tests: PASS — 4 protocol cases on each runtime (8 total), plus 10 Rust supervisor tests
parity: PASS — Node ESM and Bun use the same handshake, reverse-RPC, frame-limit, EOF and shutdown contract
benchmark: Node ESM 1,788,701 bytes, pinned Bun 90,860,802 bytes
rollback: NOT_RUN — no production default or provider behavior changed
decision: PASS — runtime spike and protocol on macOS arm64
blockers: NONE for this spike
next_action: keep pinned compiled Bun as the packaged runtime

## Contract covered

The test harness starts the same `bootstrap.mjs` entry with Node ESM and Bun when Bun is available. It verifies authenticated `runtime.hello`, ordered request IDs, reverse `host.info`, invalid parameters, clean `runtime.shutdown`, missing handshakes, oversized frames and stdin EOF. The Rust supervisor tests cover lazy spawn, deadlines, crash and protocol recovery, cancellation, session restart and process reaping.

## December 19 runtime replay

From the repository root with the locked dependencies installed:

```sh
stage=$(mktemp -d "$PWD/apps/desktop-tauri2/target/m803-replay.XXXXXX")
entry="$PWD/apps/desktop-tauri2/sidecar/spike.mjs"
bun=$(node scripts/tauri2/pinned-bun.mjs)
node_modules/.bin/esbuild "$entry" --bundle --platform=node --format=esm --target=node20 \
  '--external:@anthropic-ai/claude-agent-sdk-*' \
  --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" \
  --outfile="$stage/spike.mjs"
(cd "$stage" && "$bun" build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig "$entry" --outfile spike-bun)
node "$stage/spike.mjs" && "$stage/spike-bun"
node "$stage/spike.mjs" --socket && "$stage/spike-bun" --socket
stat -f '%z' "$stage/spike.mjs" "$stage/spike-bun"
```

Both runtimes resolved an installed SDK CLI before substituting `/usr/bin/false` in the spawn hook. Both handled the stub's exit, independently spawned `/usr/bin/printf` and completed a Unix WebSocket echo. The Node figure excludes Node and the external SDK binary. The spike used no provider requests, and packaged agent startup remains part of M8.04.
