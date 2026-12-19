# Decision 001 · Keep the production transform path in TypeScript

The [VS Code TextMate port](https://github.com/microsoft/vscode-textmate/pull/315) compares a Rust implementation with an existing JS oracle and separately tests Wasm. Here the unchanged runtime is the oracle. Each side consumes the same generated inputs. Only the probe build exports the differential test and kernel helpers.

The M0 heavy workload spends nearly all of its time mounting the project. The [M1 adapter results](BENCHMARKS.md) miss both the median and tail targets. Keep Electron, Solid, Koota, JSX/TSX source ownership and the existing synchronous transform path. A future proposal needs evidence from a representative interactive workload before introducing packing, revision checks and ECS writes.

The optional module exercises a known compose and bounds batch once at editor startup. A lazy JS chunk embeds the Wasm bytes for offline file URLs. It spends extra package bytes to avoid fetching file URLs or changing CSP. No project settings, IPC, worker, service, credential access, provider routing, telemetry or MCP changes.

## Decision 002 · Keep the M2 modules in TypeScript

The timeline trace points to repeated scanning and geometry allocation in the canvas pointer path. The second TypeScript candidate improves that path and stays local on HOLD because the workflow result varies with order and both arms exceeded the supplemental early heap limit and the common retention remains unresolved. A Rust port of that hotspot is NO-GO. Transform, animation, waveform and silence remain Rust HOLD pending a representative full-adapter and end-to-end gain. Such a gain must account for packing, copies, conversion, invalidation and writeback. Any later ABI must be versioned and validated, with independent default-OFF module flags and one-shot TypeScript fallback. [M2.05 evidence](m2-results.md).

## Decision 003 · Keep the native media worker isolated

Use the bounded PCM16LE WAV parser for the local probe, slice and analysis experiment. Pass only in-memory bytes over a private framed pipe and keep production time ranges in TypeScript because the seconds-based oracle differs on the original stereo track. Backend selection for broader codecs and redistribution awaits compatibility, packaging and license evidence. [Media pilot](m3-pilot.md).

## Decision 004 · Keep SceneIR and WebGPU offscreen

Use a versioned snapshot of a resolved frame while the reconciler retains source and state ownership. Validate the whole frame and use Canvas for unsupported scenes or GPU failure. The local goldens support the bounded subset. Preview/export integration and representative performance still gate promotion. [Renderer pilot](m4-pilot.md).

## December 13 follow-up to decisions 002–004

- Keep the M2.05 gate at 512 KiB. Both pointer arms fail, and sampled paths still reach Koota sparse-set backing arrays through the `queries` Set after world destruction. Establish causal ownership and an unchanged-gate RED/GREEN result before changing disposal or the pointer path.
- Keep native media operation-gated and fixture-only in the desktop harness. TypeScript owns seconds-to-range semantics and asset handling. Keep the bounded long-WAV experiment available for measurement while public DAPI routing, broader codecs and packaged executable selection remain on HOLD.
- Keep paint and Canvas-shaped text in separate offscreen experiments. Retain ABI v1 limits and whole-scene Canvas fallback. Require actual WebGPU frames for GPU timing and parity, and invalidate the benchmark on unexpected Canvas fallback. Paint AA coverage is heuristic. Representative preview and export parity, performance and resource budgets still gate integration.

[Task disposition](STATUS.md#december-13-local-integration-status) · [Raw evidence](evidence/oxide-20261213/README.md).

## December 13 gate follow-up to decisions 002–004

- The Koota 0.6.6 SparseSet correction removes stale generation-bearing lookup keys while preserving the sparse array and its indexed reads. The isolated before/after run matches workflow digests and reduces first-block growth in both fixed pointer variants. Both still fail 512 KiB. M2.05 stays HOLD pending attribution of the residual post-GC growth and a rerun against the existing gate.
- Keep M3's bounded WAV worker, PCM streaming, codec probe and fixture-only Electron adapter independent. The codec corpus closes sampled metadata parity, and long PCM streaming improves locally. Child or worker memory, end-to-end performance and production compatibility still gate promotion per operation.
- Keep M4's offscreen paint and Canvas-shaped text separate from the SceneIR v1 performance pilot. Graphics and text pass their local visual checks. The actual GPU preview and capture run misses the adapter and workflow thresholds. Whole-scene Canvas remains the fallback on rejected inputs and device loss. [Gate evidence](evidence/oxide-gates-20261213/README.md).

### M2.05 residual retention follow-up

- Keep M2.05 and historical pointer promotion on HOLD. The completed replication matches the archived fixture and edit results and reproduces the early retained heap failure. The controls again show the largest growth after mount and full workflow, with lower retained heap after world destruction. The archived shallow instruction stream growth and sampled path through the harness global context still leave ownership unresolved. Require a causal release result before changing reconciler disposal. [Evidence](evidence/m205-next/README.md).

### M2.06 cache budget follow-up

Retain the existing cache policy until the current-graph renderer baseline can run. Promotion requires an aggregate limit across reusable frame, texture and layer resources, with exact output under eviction, oversized fallback and rollback. [Gate status](evidence/m206/README.md).

### M2.06 candidate policy

Use one LRU per renderer with a 128 MiB candidate ceiling. Charge reusable atlas and rotation surfaces, shader source and output surfaces, and inactive masked-effect layers at four bytes per pixel. Keep decoder display surfaces and checked-out layers available to the current draw. Oversized entries render through transient allocations and release them after the synchronous consumer. Cache eviction preserves the decoder handle, including ownership transfers during splits. Retain the disabled default until the real-renderer gate passes. [Verification](evidence/m206/README.md#candidate-handoff).

### M2.06 final decision

Retain the original renderer cache policy. The 128 MiB candidate and oversized fallback matched the disabled oracle exactly, but their 96-cycle peak process-tree RSS rose to 1404096 and 1780944 KiB respectively, versus 660656 KiB with the policy disabled. Both budgeted arms cleared their logical cache counters at disposal while post-disposal RSS grew. Roll back the implementation and keep the experiment patch for replay. [Gate evidence](evidence/m206/README.md#final-gate-and-rollback).

### M3.04-prod desktop waveform checkpoint

Keep the launch default off and exclude packaged builds. A live trusted top frame can submit one sender-bound job with sequential 64 KiB chunks from its existing File. Scope the experiment to canonical mono/stereo PCM16LE WAV of at least 60 seconds. The worker reads a versioned stdin protocol and returns bounded peak bytes. TypeScript renders the waveform and scans silence. Shadow mode serves TypeScript, and the explicit dev serve mode supplies the candidate for the controlled trial. Release status remains HOLD pending the [Electron gate](evidence/m304-prod/README.md).


### M3.04-prod final decision

Retain the existing waveform implementation. The trial scoped native analysis to canonical mono/stereo PCM16LE WAV of at least 60 seconds and used a default-off, development-only opt-in with sequential 64 KiB IPC. Round 2 improved 15-minute workflow latency but added 54,368 KiB of sampled process-tree RSS. The 60-second case cleared its measured gate and the two-second control served TypeScript in both arms. The release gate requires RSS at or below TypeScript across eligible workloads. Reverse the experiment after two controlled rounds and retain both patches and raw results for local replay. [Gate and rollback verification](evidence/m304-prod/README.md).

### M5.00 — Instrument the baseline in benchmark bundles

Use the existing desktop compiler and production Canvas/Mediabunny encoder in an offline, sandboxed Electron harness. Apply checked source anchors only to the benchmark bundle and keep production export and Rust untouched. Treat source submission, flush, resolver and finalization as potentially overlapping waits. Record independently unavailable device timing in the manifest. Use separate scene captures for the synthetic WhyGrain proxy to preserve the encoder’s single-scene contract. [M5.00 evidence](evidence/m500/README.md).

### M5.00 — Round 2 validation decision

Move the overlay clear of the footage destination probe. Preserve the one-frame packet timing gate and check decoded audio endpoints against the video interval as well. Collect tone and quiet window evidence even when packet timing fails. The recorded packet excess has no confirmed codec or mux explanation, so the final run applies the full gate to the unmodified production export. [Round 1 and replay](evidence/m500/README.md#round-1-and-final-rerun).

### M5.00 — Final decision

Keep M5.00 on **HOLD** and retain Canvas/Mediabunny export. Two rounds leave the overlay fixture probe and AAC endpoint gate unresolved. Preserve the raw trial records and the verified benchmark patch sequence for local replay. A valid M5.00 baseline is required before the [M5.04a spike](m5-fframes-skia-proposal.md#L12). M5.07a depends on a native exporter for supported SceneIR scenes. M8 depends on stable native M3 and M5. [Gate evidence](evidence/m500/README.md#final-gate).

### M5.00 — Preserve exact replay inputs

Keep the measured tracked input patch local alongside the two archived harness patches. Both rounds replay from the recorded HEAD and pass all input hash checks and offline self-tests. Continue with M6.01 deterministic agent-loop profiling independently of the M5.00 gate. [Replay instructions](evidence/m500/README.md#archive-replay).

### M6.01–03 production changes held pending Electron baseline

The local Node CPU profile sampled repeated stamp analysis on fully named TSX. Keep the existing compiler and writer pending the desktop baseline, then use the paired replay to assess any narrowly scoped stamp-analysis change against exact TSX, fresh capture pixels, wall latency and peak process-tree RSS. [Profile and manager commands](evidence/m601/README.md).

The local trial candidate reuses only the outcome of a stamp traversal that found no missing IDs, keyed by path and exact file text. Each compile still discovers, reads and validates current sources. Use the corrected foreground oracle and paired desktop gate to decide whether to retain the candidate. [Scope and evidence](evidence/m601/README.md#foreground-probe-and-stamp-candidate).

### M6.01–03 final decision

Retain the original stamp, write and compile paths after two trials at `c04e3806d82163461129bb76059016d69296dbc0`. Both candidates reduced the independent disk compile median and missed the 20% end-to-end wall gate at both sizes. That establishes **HOLD** under the two-trial limit. Preserve both candidate and test patches with the shared harness and raw per-arm measurements. Both offline builds matched the original manifest hashes. [Measurements and replay](evidence/m601/README.md#final-gate-and-replay).

### M5.00 Phase 2 — Tauri 2 WKWebView baseline

Establish a separate baseline on the packaged Tauri 2 Wry host using production Canvas/Mediabunny. Probe actual disk export and independent decode for AVC MP4 with AAC, including an HTML-only paint region and a negative control, before running timed trials. Use copied projects, offline inputs, and the production capture and positioned-write path through file close. Record case manifests and attribute the associated WebKit processes before collecting performance samples. Keep the native spike gated on a complete baseline and a measured hotspot with at least 20% possible wall savings. [Phase 2 evidence](evidence/m500-tauri/README.md).

Allow at most two controlled rounds per task or technical failure. Record the first failure and root-cause evidence before applying a minimal correction for round two. A second failure closes the gate as **HOLD** or **NO-GO**. Preserve useful replay evidence and roll back only unsuccessful changes from the campaign. Runbook §6 hard stops apply immediately.

**HOLD.** Runbook §6.4 stopped the campaign after two system checks reproduced `EPERM` on the IPv4 loopback bind required by the production export driver. Resume the capability probes in an authorized isolated desktop environment that permits the listener. [Raw preflight](evidence/m500-tauri/preflight.txt).

The manager's two loopback controls passed at `beb7a2d`. Use the packaged editor's UI to exercise staged disk writes and commit, with an independent decoded treatment and control oracle. **HOLD** remains in effect pending isolated desktop replay and production capability evidence. [Desktop replay](evidence/m500-tauri/README.md#replay-in-an-authorized-desktop-session).

**2026-12-17 HOLD.** The manager's checkout was dirty at `beb7a2d`. The account's Darwin user temp directory already contained `orbital`, and the hosts share a Keychain service. The production GUI remained untested. No baseline was collected and no native export spike was started. [Capability evidence](evidence/m500-tauri/README.md#2026-12-17-hold).

### M5.01–04 Phase 2 — Preflight for the one-overlay pilot

Keep desktop background exports on the browser-grade capture path. For a future pilot, retain the existing Solid/JSX compile and mount in the trusted host flow. Resolve the work area sequentially in TypeScript and allow only a checked, immutable job and hash-verified media into a future executor. Keep project JavaScript outside any process holding secrets. A scene the pilot format cannot represent selects whole-scene Canvas/Mediabunny fallback before opening a destination. A stale or malformed job is rejected. The selected pilot is AVC/AAC MP4 with one footage layer, one solid rectangular overlay above it, and one resolved stereo audio track. [Path and snapshot contract](evidence/m500-tauri/prep.md).

**HOLD.** The manager's workspace check and tests exited 0. Workspace lint exited 1. The isolated web lint reproduced three diagnostics unchanged from `HEAD`, so Runbook §5 remains unmet. [Verification results](evidence/m500-tauri/prep.md#manager-workspace-verification).

## Decision 005 · Tauri 2 + WKWebView + Rust Core with Lazy JS Sidecar for Agent, MCP, and BYOK

Keep `apps/desktop-tauri2` and the native Rust SWC child process (`orbital-compile` / `orbital-edit`) as the desktop shell on macOS arm64, while keeping `apps/desktop` (Electron) as the supported fallback until all M8 gates pass.

Host Agent Chat (`packages/agent-chat/src/host/`, `@anthropic-ai/claude-agent-sdk` and CLI harnesses), the BYOK gateway (`apps/desktop/src/ai-providers/gateway.ts`), and the MCP/DAPI server (`apps/desktop/src/dapi/server.ts`) in a **lazy JS sidecar** over a private RPC channel (Bun single binary preferred after spike validation, with Node-compatible ESM as the fallback runtime sharing the exact same RPC protocol). This adopts `rokartur/rscode`'s Bun sidecar RPC isolation pattern for JS/TS ecosystems without rewriting the SolidJS UI in GPUI.

Security and lifecycle boundaries:
- **Rust Host ownership:** `apps/desktop-tauri2` owns OS Keychain access (`SecureStorage` `encryptString`/`decryptString` exposed only to the sidecar over private RPC), scoped filesystem permissions (`scoped_fs.rs`), child compiler/editor execution, `DAPI_WIRE` brokering to the WKWebView renderer, and lazy sidecar process lifecycle (0 MB idle sidecar overhead when Agent/BYOK/MCP is unused).
- **Credential & paid-call isolation:** Never expose raw credentials to the WKWebView renderer, external agents, or logs; preserve fail-closed BYOK routing, single-submit paid semantics, and no Cloud fallback.
- **OAuth gating:** Keep `ENABLED = false` in `apps/desktop-tauri2/src/auth.rs` until the hosted callback (`tauri2-callback.html`) and PKCE flow for `orbital-tauri2://` are deployed and approved.

## Decision 006 · Track C closeout disposition (2026-12-18)

Keep Track C on **HOLD**. The integration checkout does not ancestrally include A5, the `0.1.0` pin, or B3, so no release claim can be made until branch reconciliation is explicitly performed. Preserve the lazy Bun sidecar and the existing security boundaries. Do not enable OAuth, signing, notarization, paid BYOK, or native Claude Agent SDK rewrite. Product WKWebView Save As/export evidence and M8.02 paired measurements remain open because the authorized isolated GUI and clean reproducibility conditions were unavailable. Workflow Electron references and generated-bundle SBOM review remain M8.07 blockers.
