# M8.02

baseline_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494  
candidate_sha: 906a71f9011b495fe1c1122442c7cc6c5c06e494  
branch: codex-m8-02  
platform: macOS arm64, Node 26.15.1  
scope: `scripts/tauri2/m8-benchmark.mjs` and its unit tests  
commands: `node --test scripts/tauri2/m8-benchmark.test.mjs`; `node scripts/tauri2/m8-benchmark.mjs --tauri <tauri.app> --electron <electron.app> --out <private-dir>`  
tests: PASS  
parity: NOT_RUN  
benchmark: NOT_RUN in this checkout because no packaged Tauri or Electron app bundles were available. The harness records missing bundles as `NOT_RUN`; it never treats missing GUI samples as zero.  
rollback: PASS (the change is an opt-in benchmark script and does not alter either runtime)  
decision: HOLD  
blockers: packaged arm64 bundles and an accessible GUI session are required for cold-start and RSS measurements  
next_action: build one stock arm64 Tauri bundle and one Electron bundle from the same source, then run three alternating trials with a matched edit/reload interaction script

The harness reports bundle bytes, cold launch-to-visible-window time, idle process-tree RSS, and optional edit/reload peak RSS. RSS is explicitly scoped to the launched PID and descendants returned by `ps`, so detached WKWebView/XPC processes require a follow-up process inventory before a gate can be accepted. Edit/reload remains `NOT_RUN` unless the caller supplies `--tauri-interaction` and `--electron-interaction` scripts, so a window-only run cannot be mistaken for the M8.02 gate.

## December 19 launch diagnostic

A single window-only probe used the existing Tauri bundle and a manually staged Electron test bundle. It measured bundle size and host-descendant RSS after two seconds of idle. The numbers are diagnostic because the bundles lack matched provenance, WebKit XPC RSS was excluded, and the script did not confirm a matched edit/reload workload.

| Arm | Launch to window (ms) | Host tree RSS (KiB) | Unique bundle bytes |
| --- | ---: | ---: | ---: |
| Tauri | 531 | 117392 | 218889404 |
| Electron | 2392 | 476208 | 389850070 |

Node 26 exited while extracting the Electron ZIP and left an incomplete application despite exit 0. Running `SKIP_SIGN=1 /opt/homebrew/opt/node@24/bin/node ../../node_modules/.bin/electron-forge package --arch=arm64` from `apps/desktop` emitted the Forge bundle. The diagnostic above preceded that recovery, so its Electron measurements are from the manually staged arm. The paired M8.02 gate remains open.
