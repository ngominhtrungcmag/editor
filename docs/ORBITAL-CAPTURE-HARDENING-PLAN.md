# Orbital capture hardening plan

## Context

GitHub issue #2 reports renderer crashes during capture of high-node scenes.
The observed production case had roughly 88,538 nodes, a 764.1 second workarea,
and a multi-position capture that timed out and then crashed the renderer.

The current local patch splits captures for scenes with at least 50,000
`Source` nodes into batches of two frames. It preserves request order and
returns a structured error when a batch fails.

This document is a handoff for a later session. Do not assume that the current
batching patch bounds memory. It calls `renderFrames` repeatedly on the same
capture world, encoder, canvas, decoders, and renderer process.

## External reference

Claude was consulted through `hc` with the `opus` model alias. The environment
did not expose a concrete model ID, so the exact Opus 5.6 version was not
independently verified.

Useful HyperFrames references include these merged changes and design patterns.

- [PR #10291](https://github.com/heygen-com/hyperframes/pull/10291) adds progress-aware page watchdog behavior, fixed deadlines, and failure classification.
- [PR #10298](https://github.com/heygen-com/hyperframes/pull/10298) skips redundant startup seeks only when timeline identity, time, and root binding state are unchanged.
- [PR #4061](https://github.com/heygen-com/hyperframes/pull/4061) and [PR #5334](https://github.com/heygen-com/hyperframes/pull/5334) use format-aware resource estimates and degrade to streaming when possible.
- [PR #9818](https://github.com/heygen-com/hyperframes/pull/9818) fuses per-frame host round trips and writes frames asynchronously.
- [PR #5719](https://github.com/heygen-com/hyperframes/pull/5719) and [PR #5726](https://github.com/heygen-com/hyperframes/pull/5726) delay far preview scenes only when dependency analysis proves it safe.
- [PR #9775](https://github.com/heygen-com/hyperframes/pull/9775) adds diagnostics for effects dropped by the compositor.
- [PR #9814](https://github.com/heygen-com/hyperframes/pull/9814) uses Chrome coverage screenshots to preserve clip and mask behavior.

## Important findings

### The current batching is logical batching

Calling `encoder.renderFrames(..., batch)` multiple times does not dispose the
capture world between batches. It may reduce consecutive work, but it does not
prove that accumulated renderer, decoder, canvas, or GPU state is released.

Resource batching would capture a batch, dispose the world, remount the scene,
and then capture the next batch. That approach must pass pixel-parity tests
because stateful scenes can observe remounts differently.

### The node threshold is only a heuristic

`Source` count does not measure text, effects, media decoders, DOM paint state,
canvas pixels, or GPU allocations. A scene below the threshold may still fail.
Measure resource phases before choosing a permanent threshold.

### Renderer crashes cannot be caught in the renderer

If the Electron renderer or GPU process dies, a renderer-side `try/catch` cannot
produce a structured response. Main process diagnostics and, if necessary, a
disposable capture renderer are required.

### Existing patch regression

The high-node `separate` path currently returns only `png` and `timecode`.
`encoder.render()` also returns `hash` and `format` metadata, so the batched path
must preserve those fields.

## Implementation order

### P0. Correct cancellation and lifecycle

- Pass `ctx.signal` into `createImageEncoder`.
- Pass a bounded readiness timeout into the encoder.
- Check cancellation after capture-world creation, during warmup, between frames,
  and after image encoding.
- Ensure one capture world, its canvas, decoders, bitmaps, and signal listeners
  are disposed exactly once.
- Do not start a second capture until a cancelled capture acknowledges disposal.
- Preserve `hash` and `format` in batched separate output.
- Keep output order and duplicate requested frames exactly as requested.

### P1. Add phase telemetry before changing architecture

Record phase start and completion in the main process so the last phase survives
a renderer crash.

Measure at least these phases.

- compile
- mount
- prune
- warmup
- each system pass per frame
- encode
- sheet composition
- dispose

Record these resource counters.

- node count before and after pruning
- live capture worlds
- decoder count
- canvas pixel count
- renderer and GPU process memory
- elapsed time per frame
- renderer exit reason and exit code

Run these experiments on generated 60k and 90k scenes with 1, 4, and 9 frames
at 360p and 540p.

1. One frame on a fresh app
2. Nine frames on a fresh app
3. Cancel during capture, then capture one frame

Interpretation should distinguish mount cost, per-frame growth, and leaked
worlds or decoders after cancellation.

### P2. Define a structured error contract

Do not report resource failures as `invalid-input`. Add capture-specific codes
or an equivalent typed error structure.

```ts
{
  code: "capture-failed" | "capture-timeout" | "renderer-crashed",
  phase: "compile" | "mount" | "warmup" | "frame" | "encode" | "sheet",
  requestedFrames: number[],
  completedFrames: number[],
  failedFrame?: number,
  nodeCount?: number,
  elapsedMs: number,
  retryable: boolean,
  suggestion?: string
}
```

Return completed-frame metadata separately from success. Do not silently lower
resolution, omit frames, or drop effects.

### P3. Add a main-process watchdog

The watchdog belongs in main because a blocked renderer cannot run its own timer.

- Progress means a completed phase or completed frame.
- A heartbeat alone is not progress.
- Use a hard deadline that progress cannot extend forever.
- Set the deadline below the client timeout so the structured error wins.
- On expiry, request cancellation, wait for a short grace period, then classify
  the result.
- Treat Electron `render-process-gone` as a diagnostic and classify `oom`,
  `crashed`, and `killed` separately.
- Never kill the primary editor renderer automatically when it may contain
  unsaved user state.

### P4. Choose between remount batching and isolation

Use remount batching only if telemetry shows memory growth across frames and
dispose returns memory to a stable baseline. Choose batch size from measured
growth rather than the current fixed threshold.

Use a disposable hidden renderer if a single frame on a fresh app can still
crash. Verify that the hidden renderer is a separate OS process. A same-origin
window may still share the crashing process.

## Cache rules

Do not add a cross-request world cache during the first hardening pass. It would
keep the largest allocation alive and complicate crash recovery.

Within one capture, skip work only when time, world revision, and readiness state
are unchanged. Same time alone is insufficient because ticker state, DOM paint,
or readiness can change.

If a cache is later justified, key it with the compiled bundle hash, scene stamp,
frame rate, composition contract, mode, asset revisions, and font set. Discard it
on cancel, error, backward seek, or project switch.

## Regression tests

### Unit tests

- Unsorted and duplicate frames render in ascending internal order and return in
  request order.
- Abort during warmup, frame two, and encoding disposes exactly once.
- A second capture waits for the first cancellation to acknowledge disposal.
- Abort remains effective across multiple `renderFrames` calls.
- Separate capture keeps `hash` and `format` metadata.
- Failed batches report the exact requested positions.

### Main-process tests

- Progress resets the stall timer but never extends the hard deadline.
- Renderer crash produces a coded error with the last known phase.
- The next capture can recover after a crashed disposable renderer.
- Cancellation caused by the caller does not become a renderer-crash error.

### Nightly high-node tests

- Generated 60k and 90k node scenes
- 764 second workarea
- 1, 4, and 9 requested frames
- 360p and 540p
- cancel, then `check`, then capture again
- twenty repeated captures with memory plateau checks
- pixel parity between single-frame and multi-frame requests

## Do not copy blindly from HyperFrames

- Their page watchdog may assume a disposable page. Orbital protects an editor
  window with unsaved work.
- Their same-time seek skip depends on their timeline binding invariants. Orbital
  has `useTicker`, DOM-backed paint, readiness barriers, and motion state.
- Their disk fallback is less directly applicable because Orbital capture is
  already sequential. Heap and GPU pressure need measurement first.
- Their fused CDP path may not map to Orbital's local encoder path.
- Far-scene deferral can break masks, transitions, captions, or tickers unless
  preview and export semantics remain explicitly separate.
- Chrome screenshots can be useful as a test oracle, but they should not replace
  Orbital's export-equivalent capture path.

## Current status

P0, the error contract (P2) and the main-process deadline (P3) are implemented.
Memory telemetry (P1) and the choice between remount batching and an isolated
renderer (P4) are still open: batches share one capture world, so they do not
bound memory. The separate-output `hash` and `format` regression is fixed.
