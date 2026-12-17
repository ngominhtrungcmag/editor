# Math ABI 1

Source under packages/runtime/src/math remains unchanged. Rust functions live in rust/crates/orbital-math/src/lib.rs. Matrices use a,b,c,d,e,f. Points use x,y. Decomposition uses x,y,rotation,scaleX,scaleY,skewX,skewY. Angles in degrees. Bounds use minX,minY,maxX,maxY.

| Oracle | Rust in corresponding order |
|---|---|
|common.ts · degToRad, radToDeg, clamp|deg_to_rad, rad_to_deg, clamp|
|matrix2d.ts · identity2D, compose2D, multiply2D, translate2D, rotate2D, scale2D, skew2D, decompose2D|identity, compose, multiply, translate, rotate, scale, skew, decompose|
|aabb.ts · aabbFromTransformedRect, aabbsIntersect, rectToQuad, transformPoint, invert2D, pointInQuad, quadsIntersect, quadContainsQuad, quadCenter|transformed_aabb, aabbs_intersect, rect_to_quad, transform_point, invert, point_in_quad, quads_intersect, quad_contains_quad, quad_center|

The rust-bridge instance accepts separate Float64Array buffers. compose2DBatch packs x,y,rotation,scaleX,scaleY,pivotX,pivotY,skewX,skewY and returns six matrix values per row. transformedAabbBatch packs matrix,w,h and returns four bounds. Validation rejects mismatched strides, lengths and shared backing buffers. Bindgen copies the input and returns an owned array. Copy to caller output only after shape validation. Failed initialization, ABI mismatch, trap or output shape failure leaves TS active for the instance. No asynchronous entity writes.

Run `node tests/parity/oracle.mjs /tmp/oracle.json` for the tagged TS dump. Seed 1729 and SHA-256 pinned in the generator. Finite tolerance is 1e-9 + 1e-9 × abs(expected), signed zeros and nonfinite values checked separately. Never update the digest from Rust. Inverse divides by determinant even when singular. Quad intersection tests vertex containment. The existing ray test determines boundary inclusion.

## EP02 Round 4 instrumentation boundaries

These are TypeScript measurement points for the offline replay.

| Boundary | Production symbols and scope |
| --- | --- |
| Compile and mount | Main calls `compileProject` in `apps/desktop/src/projects.ts` on the staged copy. Renderer calls `createRuntimeWorld`, `mount` in `packages/reconciler/src/mount.ts` and `transformSystem`. Time the mount separately from draining `FramePromises`. |
| Preview handlers | `filmstrip` and `waveform` in `apps/web/src/dapi/handlers/` resolve the asset and call `filmstripAsset` or `waveformAsset`. The waveform handler also resolves optional kernels. Time each whole handler and its nested `dataUrlToBytes` call in `apps/web/src/dapi/lib/png.ts`. |
| Media and PNG | In `packages/runtime/src/media/transcode.ts`, measure input and track opening, `CanvasSink.canvasesAtTimestamps` waits and canvas draws in `renderFilmstrip`, and `AudioSampleSink.samples` waits, sample copies and reduction in `downsampleAudio`. Include canvas drawing and `toPngDataUrl` for PNG blob encoding and FileReader conversion. The iterator waits include any work inside the sink. Count sample closures and `Input.dispose` where observable. |
| Playback and seeking | `togglePlayback`, `setPlayhead` and `stopPlayback` in `packages/runtime/src/actions/playback.ts` drive `playbackSystem` and its decoder forwarding. Measure through frame readiness and `renderSystem` for playback, seeks and scripted scene switches. Attribute resource activity at `VideoBuffer` and `AudioDecoder` in `packages/runtime/src/media/` where observable. |
| Teardown and idle | Time `Mount.dispose`, world destruction and the separately awaited `AssetLibrary.dispose` in `packages/assets/src/library.ts`. Track resources with counters that do not retain scene or media objects. Sample idle in the caller after cycle ownership ends. |
| Process accounting | Electron `app.getAppMetrics()` supplies role labels. OS sampling covers main, renderer, GPU, utility and extra descendants such as esbuild. Renderer heap and process-owned external/buffer readings cover only the process and runtime exposing them. |

[Measurement protocol](BENCHMARKS.md#ep02-round-4-protocol).

## M2 module boundaries

| Module | Current path and checked contract |
| --- | --- |
| Timeline | `apps/web/src/engine/timeline`. Pointer coordinates are in device pixels. Previous-frame encounter order controls the primary hit and passthrough preserves membership. Exact snapshots cover layout, collapsed groups, viewport, row heights, snap ties, overlap, trim and split. |
| Transform and visibility | `packages/runtime/src/systems/{transform,playback}.ts`. The oracle records ordered IDs, parents, matrices, bounds, visibility and clip placement while existing Koota systems own updates. |
| Motion | `packages/runtime/src/systems/motion.ts`. Keyframe sampling and custom Anime.js ticks remain on the TS path. |
| Audio | `apps/web/src/engine/silence/detect.ts` and `packages/assets/src/derive/waveform-worker.ts`. Existing workers own decoding, filter history, aggregation and output buffers. Exact comparisons cover waveform bytes, envelope bytes and silence endpoints. |

All four retain their TypeScript execution and existing data contracts. [Oracle and checkpoints](m2-oracle.md) · [Module decisions](m2-results.md).

## M3 and M4 pilot boundaries

| Pilot | Entry point and contract |
| --- | --- |
| M3 media | `scripts/rust/m3/host.mjs` sends bounded in-memory PCM16LE WAV requests to `rust/crates/orbital-worker`. Project and revision gate result delivery. The DAPI probe handler and runtime media code provide TypeScript oracles. Production time ranges stay in TypeScript. |
| M4 renderer | `scripts/rust/m4/scene.mjs` validates the SceneIR v1 snapshot. `rust/crates/orbital-render` tessellates supported geometry. `scripts/rust/m4/gpu.mjs` draws offscreen and selects full Canvas fallback. Runtime `systems/render.ts` in `offline-video` mode supplies the Canvas oracle. |

[M3 protocol and bounds](m3-pilot.md#boundary-and-verification) · [M4 capability inventory](m4-pilot.md#compatibility-inventory).

## December 13 pilot boundaries

| Task | Isolated path and owner |
| --- | --- |
| M2.05 | `scripts/benchmarks/m2-retain-*` compares independent pointer arms and controls. Profiling and post-GC gating run separately. The reconciler and TypeScript runtime own world state. |
| M3 probe | `scripts/rust/m3/probe-*` compares generated media via local ffprobe with the existing DAPI probe handler and fixture asset bindings. Production metadata and output schema stay with DAPI. |
| M3 streaming | `scripts/rust/m3/stream-host.mjs` owns range selection and a versioned one-entry cache. `rust/crates/orbital-worker/src/bin/stream-wav.rs` performs bounded PCM16LE reads in 64 KiB blocks. Project/revision and file changes invalidate results. |
| M3 adapter | `scripts/rust/m3/adapter-*` hosts a fixture-only PCM16 WAV probe capability in the test Electron main. Existing renderer handlers supply the TypeScript oracle and fallback for other operations. |
| M4 paint and text | `scripts/rust/m4/paint-*` validates bounded gradients, rect clips and masks, RGBA8 images and a restricted screen blend over ABI v1 geometry. `text-*` rasterizes production-shaped Canvas text into a WebGPU atlas. `paint-regression.mjs` covers isolated alpha-64 loss and AA controls. The reconciler owns layout and source, and Canvas owns unsupported scenes. |
| M4 performance | `scripts/rust/m4/perf-*` measures SceneIR v1 preview, raw pixel capture and the production runtime Canvas stage with v1 limits. `perf-regression.mjs` verifies rejection of unexpected Canvas frames during GPU sampling and parity. |

[Source hashes and commands](evidence/oxide-20261213/README.md).

## December 13 gate follow-up boundaries

| Task | Verified local boundary |
| --- | --- |
| M2.05 | The production dependency patch corrects stale generation-bearing keys in Koota SparseSet remove, clear and sort, keeping the array, index, and swap behavior. The release harness uses the same archived pointer blobs, pinned reconciler and harness on both sides of the change. Only Koota ESM differs among bundled inputs. |
| M3 codec probe | The subprocess returns native metadata alongside the DAPI-compatible value. Bounded AV1 packet evidence supports the sampled compatibility digits, HEVC native evidence keeps its sample entry, and H.264 keeps its validated avc1 or avc3 entry. Public metadata stays owned by the production DAPI handler. |
| M3 streaming | The macOS/Linux worker performs bounded file reads. The TypeScript host owns seconds-to-frame rules and derives the expected count before accepting or caching output. Zero-count requests reject block markers before callback delivery. |
| M3 desktop adapter | The fixture registry and Electron main private stdio capability cover eligible WAV probes. Grab, filmstrip, waveform and thumbnail run through existing TypeScript handlers in the harness. |
| M4 performance and text | The SceneIR v1 GPU pilot reuses frame surfaces and invariant data, and verifies the actual GPU backend for each timed and parity sample. The separate text pilot rasterizes text shaped by Canvas and uploads an atlas. Unsupported scenes use the full Canvas frame. |

[Verified sources and independent pilot evidence](evidence/oxide-gates-20261213/README.md).
