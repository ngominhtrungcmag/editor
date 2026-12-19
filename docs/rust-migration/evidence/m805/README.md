# M8.05 MCP / DAPI / CLI bridge

baseline_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
candidate_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494
branch: codex-m8-05
platform: macOS arm64, Node 26.15.1, Bun 1.4.5
scope: `apps/desktop-tauri2/src/bridge.rs`, `apps/desktop-tauri2/sidecar/mcp.ts`, `apps/desktop-tauri2/sidecar/settings.ts`, `apps/desktop-tauri2/sidecar/cli-transport.ts`, `scripts/tauri2/dapi.test.mjs`
commands: `node --test scripts/tauri2/dapi.test.mjs`
tests: PASS — compiled sidecar DAPI/MCP transfer and CLI settings suite, 2 tests
parity: PASS — DAPI tool listing/call, reverse `dapi:call`, cancellation/error paths, MCP apply/status and isolated CLI install/status/uninstall contracts
benchmark: NONE
rollback: PASS — no production source changed; existing TypeScript/Electron fallback remains available
decision: HOLD
blockers: concurrent multi-project isolation in a clean packaged environment remains unverified
next_action: run packaged Tauri smoke with a clean account and verify `dapi:call`/`dapi:reply` plus concurrent project isolation

The bridge already sends DAPI calls through the Rust host to the active renderer document token, rejects stale or oversized transfers, and routes MCP/CLI settings through the lazy sidecar. The focused test uses synthetic reverse replies and private temporary state, so it does not contact a provider or use a real credential.

The December 19 product-bundle replay ran `orbital-cli context` for both disposable drafts through real WKWebView. Context reported the matching project before and after a live switch in the same host. After the switch the returned context contained B and did not contain A. [Project handoff replay](../m801/README.md#packaged-macos-arm64-replay).
