# Orbital Studio Electron Optimization Plan

## Goal

Optimize the current Electron architecture while preserving the existing product surface.

Keep the following unchanged:

- Electron
- SolidJS
- Koota ECS
- JSX/TSX authoring
- Canvas, WebCodecs and Mediabunny
- Current editor UI and video-editing workflow
- DAPI, MCP and AI features

Focus on:

- Renderer, browser, GPU and utility-process memory
- Project open and JSX mount time
- Timeline performance with large projects
- Video scrubbing
- Capture and export
- Lifecycle cleanup and long-running stability

## Principles

1. Measure before changing behavior.
2. Preserve golden PNG, audio and scene-tree parity.
3. Give every resource a clear owner and disposal path.
4. Avoid sending large frame payloads through JSON IPC.
5. Put byte or pixel limits on every cache.
6. Keep changes behind feature flags when rollback is needed.
7. Measure editor, preview and export as separate workloads.

## Target Architecture

```text
Electron main
  ├── project and file service
  ├── export coordinator
  ├── worker pool
  └── cache registry

Editor renderer
  ├── SolidJS UI
  ├── Koota authoring world
  ├── Canvas preview
  └── timeline interaction

Media workers
  ├── media probe
  ├── video thumbnail and frame decode
  ├── waveform
  ├── silence detection
  └── keyframe indexing

Export worker
  ├── capture world
  ├── bounded frame queue
  ├── audio mix
  └── Mediabunny or FFmpeg encoding
```

## Phase 0. Baseline and Instrumentation

**Priority:** P0. This phase must complete before performance changes are accepted.

Create a fixed benchmark corpus containing small projects, 1,000-node and 5,000-node scenes, large timelines, 1080p and 4K video, captions, masks, shaders and multiple audio tracks.

Measure separately:

- Electron main RSS
- Renderer RSS
- Browser, GPU and utility-process RSS
- JavaScript heap and external memory
- GPU memory when available
- Koota entity count
- Listener, ticker, decoder and canvas counts
- Mount, capture and export time
- Playback frame time and dropped frames

Store the commit SHA, environment, asset hashes, scene hashes, raw JSON and golden output hashes with every run.

**Gate**

The baseline is reproducible from a clean profile and reports process-level memory rather than a single combined number.

## Phase 1. Resource Ownership and Lifecycle

**Priority:** P0. Run in parallel with instrumentation work after the measurement contract is fixed.

Audit editor, capture, thumbnail, filmstrip and export worlds. Each world must have one owner and one disposal path.

Ensure disposal covers decoders, canvases, tickers, observers, audio graphs and cache leases.

For media decoders:

- terminate idle decoders
- cancel superseded seeks
- close decoders when a project closes
- clean up on export cancellation
- verify decoder counts after repeated lifecycle cycles

For canvases:

- reuse capture canvases
- pool `OffscreenCanvas` by resolution
- reset canvas size before cache return
- release backing stores when ownership ends

**Gate**

World count, decoder count, ticker count and listener count return to baseline after disposal. Heap growth across the agreed lifecycle soak stays within the selected threshold.

## Phase 2. Cache Architecture

**Priority:** P0. Depends on the memory inventory and cache ownership map.

Standardize cache keys, owners, budgets, eviction counters and invalidation rules.

Caches include video frames, thumbnails, waveforms, fonts, paths, gradients, shaders and capture results.

Use pixel budgets for video frames and byte budgets for other caches. Separate preview, timeline and export caches. Use a proxy-resolution cache while scrubbing.

**Gate**

Scrubbing, project switching and repeated export do not grow memory without bound. Cache eviction respects the configured budget and output hashes remain unchanged.

## Phase 3. Reconciler and Scene Mounting

**Priority:** P1. Keep this work isolated from cache and media changes until parity is recorded.

Optimize the known TypeScript hot paths before introducing another runtime.

- skip equal property writes
- batch property updates
- delay observer notification until a batch ends
- avoid rebuilding indexes after each node
- reuse static subtrees
- distinguish structural updates from animated updates
- reduce recursive propagation
- cache child order and direct-child bounds
- dispose Solid effects by subtree

Test flat, nested, conditional, reorder, reparent, reload, undo, redo, failed-mount and disposal cases.

**Gate**

Entity IDs, source stamps, timeline order, dynamic property semantics and exact image output remain unchanged.

## Phase 4. Timeline and Playback

**Priority:** P1. Share the benchmark corpus with the reconciler work and keep interaction semantics unchanged.

- cache row layout by revision
- recompute only affected timeline regions
- cache clip bounds
- batch snapping queries
- avoid repeated row-height reads
- separate selection state from render state
- pause scheduling while the window is hidden
- evaluate only visible or active animation nodes

**Gate**

Validate large timelines, drag, seek, zoom, scroll, playback at 30 and 60 fps, collapsed groups, split, trim and keyframe editing.

## Phase 5. Render Invalidation and Canvas

**Priority:** P1. Start after the render invalidation counters and canvas allocation probes are available.

Split rendering into independent revisions for static background, static geometry, animated geometry, media, captions and HUD overlays.

Cache `Path2D`, gradients, text layout and static bitmaps. Avoid object creation in the render loop and reduce redundant canvas state changes.

Use dirty regions only where parity tests show that the scene semantics remain safe.

**Gate**

Measure p50 and p95 frame time, dropped frames and allocations for static, animated, masked, blurred and caption-heavy scenes at 1080p and 4K.

## Phase 6. Media Workers

**Priority:** P1. Use the same media fixtures and process-level memory probes as the baseline.

Move media probe, thumbnails, waveform, silence detection, keyframe indexing, contact sheets and long audio analysis out of the interactive renderer.

Use small structured metadata messages and transferable buffers for binary data. Add bounded queues, cancellation, stale-result rejection, timeout and worker restart handling.

**Gate**

Test worker crash recovery, cancellation, project switching, missing files, corrupt media, long audio and concurrent 4K assets.

## Phase 7. Export Pipeline

**Priority:** P1. Keep export changes behind a separate flag until audio, frame and cancellation parity pass.

Keep capture worlds isolated from the editor world. Use immutable project revisions, shared asset manifests, bounded frame queues and streamed encoding.

For audio, use bounded sample buffers, rational frame boundaries and explicit cleanup for offline contexts and worklets.

**Gate**

Validate 1080p, 4K, audio-only, video-only, multiple audio tracks, cancellation, encoder failure, project changes during export, A/V drift and RSS peak.

## Phase 8. Electron Process Architecture

**Priority:** P2. Apply after the renderer, media and export ownership boundaries are measured.

Keep window lifecycle, project services, secure filesystem access, export coordination and worker management in the main process.

Keep UI, authoring state, selection, timeline input and preview surface in the editor renderer.

Lazy-load AI providers, MCP modules, media tools and nonessential diagnostics. Reduce preload initialization and record first project open separately from application startup.

## Phase 9. Verification and Release

**Priority:** P0 for every merged change. The release gate runs after the selected optimization set is integrated.

Run workspace type checks, lint, unit tests, parity tests, packaged Electron smoke, project reload, undo/redo, export smoke, lifecycle soak, long playback, cancellation, project switching, clean-profile tests and existing-profile migration checks.

Suggested performance gates:

- mount median improves by at least 20 percent
- full edit cycle improves by at least 10 percent
- timeline p95 improves by at least 20 percent
- scrub RSS stays within its budget
- export RSS does not grow with duration
- lifecycle heap growth stays below the selected threshold
- no pixel or audio regression
- no decoder, worker or ticker leak

## AI Agent Execution Model

Run independent workstreams in parallel after Phase 0 fixes the benchmark contract.

| Workstream | Agent responsibility | Required handoff |
| --- | --- | --- |
| Measurement | process RSS, heap, GPU, lifecycle and frame probes | reproducible raw reports |
| Lifecycle | worlds, decoders, canvases, tickers and listener disposal | lifecycle proof and cleanup tests |
| Cache | cache registry, budgets, eviction and invalidation | budget tests and memory reports |
| Reconciler | equal-write suppression, batching and observer work | scene parity and mount benchmark |
| Timeline | row layout, snapping, playback and invalidation | interaction parity and frame benchmark |
| Canvas | render invalidation, object reuse and dirty regions | PNG parity and allocation report |
| Media | probe, thumbnails, waveform, silence and keyframes | worker contract and cancellation tests |
| Export | capture, audio, frame queue and encoder backpressure | A/V parity and export stress report |
| Integration | flags, IPC, packaging and rollback | packaged smoke and rollback evidence |

Every agent must work from the shared benchmark corpus, use the current branch state, preserve unrelated dirty work and report changed files, commands, raw evidence and remaining gaps.

The integration agent merges only changes that pass the relevant parity gate. Agents may proceed concurrently when they own separate files and contracts. Shared interfaces such as cache keys, render invalidation events, worker messages and export state must be reviewed as one contract before implementation branches diverge.

## Completion Criteria

The plan is complete when the selected optimization set meets the performance gates, passes the complete parity suite and has packaged Electron evidence. The plan does not require replacing Electron with Rust. A later native worker can be added only when a measured bottleneck justifies it.

## Expected Outcome

Orbital remains an Electron application with the current UI and editing workflow. The renderer becomes more efficient, timeline interaction becomes more predictable, media work leaves the interactive renderer, export no longer blocks editing, caches have explicit limits and lifecycle memory behavior is measurable.

Rust can be added later as a native worker only when a benchmark proves that Electron cannot meet a specific target.
