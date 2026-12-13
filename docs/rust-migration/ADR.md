# Decision 001 · Keep the production transform path in TypeScript

The [VS Code TextMate port](https://github.com/microsoft/vscode-textmate/pull/315) compares a Rust implementation with an existing JS oracle and separately tests Wasm. Here the unchanged runtime is the oracle. Each side consumes the same generated inputs. Only the probe build exports the differential test and kernel helpers.

The M0 heavy workload spends nearly all of its time mounting the project. The [M1 adapter results](BENCHMARKS.md) miss both the median and tail targets. Keep Electron, Solid, Koota, JSX/TSX source ownership and the existing synchronous transform path. A future proposal needs evidence from a representative interactive workload before introducing packing, revision checks and ECS writes.

The optional module exercises a known compose and bounds batch once at editor startup. A lazy JS chunk embeds the Wasm bytes for offline file URLs. It spends extra package bytes to avoid fetching file URLs or changing CSP. No project settings, IPC, worker, service, credential access, provider routing, telemetry or MCP changes.

## Decision 002 · Keep the M2 modules in TypeScript

The timeline trace points to repeated scanning and geometry allocation in the canvas pointer path. The second TypeScript candidate improves that path and stays local on HOLD because the workflow result varies with order and both arms exceeded the supplemental early heap limit and the common retention remains unresolved. A Rust port of that hotspot is NO-GO. Transform, animation, waveform and silence remain Rust HOLD pending a representative full-adapter and end-to-end gain. Such a gain must account for packing, copies, conversion, invalidation and writeback. Any later ABI must be versioned and validated, with independent default-OFF module flags and one-shot TypeScript fallback. [M2.05 evidence](m2-results.md).
