# M4 offscreen renderer pilot

**Pilot PASS on arm64 macOS. M4 promotion HOLD.** M4.01–03 are implemented as an isolated experiment. The worker's restricted session produced SIGABRT before Electron returned a result. The manager's desktop run passed the golden and real device-loss checks on Electron 43.1.1, Chromium 150 and Apple Metal 3 with a hardware adapter.

## Compatibility inventory

| Production surface | SceneIR v1 coverage |
| --- | --- |
| `systems/render.ts` and JSX rect, ellipse, path and group | Sharp rectangles, ellipses, single closed strictly convex line paths, nested groups, and resolved local affine transforms. Ellipses use 128 segments and a 512 px projected diameter limit. Rounded corners, regular polygons, curves, holes, multiple subpaths, fill rules, path trim and viewBox require Canvas. |
| Paint and stroke rendering, `systems/gradients.ts`, JSX paints and styles | One solid RGBA fill and one centered solid miter stroke per shape, in that order. Source-over premultiplied alpha and inherited per-draw group opacity. Gradients, stacked paints, dashes, other joins, shadows, effects, adjustments and other blend modes require Canvas. Strokes that exceed miter limit 10 or collapse the inset also require Canvas. |
| Node traversal, timing, JSX masks and transitions | Stable IDs and sibling order, integer frame and half-open visibility ranges. The harness uses a transparent viewport-sized scene with identity camera. Authored clips, masks, transitions and animation evaluation require Canvas. Frames with resolved transforms and opacity can be represented without encoding animation rules. |
| `utils/text.ts`, JSX text, fonts and captions | Text shaping, glyphs, fonts, captions and text animation require Canvas. |
| `utils/surface.ts`, shader and media modules, JSX media and surface paints | Assets, external or custom surfaces, HTML, WGSL project shaders, waveforms, image/video decoders, audio and three.js integrations are outside this subset. Any such requirement selects the existing whole-scene path. |

## Boundary and rendering

The generated fixtures use the production reconciler's `RuntimeDocument` and runtime ECS. The pilot snapshots one resolved frame with stable fixture IDs, sibling indices, affine matrices, opacity, dimensions, timing and paints. SceneIR v1 explicitly declares capabilities and carries reserved asset, clip and text fields. The validator accepts empty assets and clips, null text, and exactly the `solid` and `source-over` capabilities. Unknown fields, node kinds, paint kinds and versions reject the entire frame. The fixture snapshot producer has a closed source vocabulary. Arbitrary JSX/ECS export and capability discovery remain future work. The reconciler owns the source and runtime state.

The boundary permits at most 128 nodes, eight levels below the root node level, 32 points per path, 1024×1024 pixels and coordinates or affine components within ±8192. The Rust ABI checks record lengths, finite values, geometry, convexity and stroke bounds before returning one ordered triangle list. WGSL maps the Rust vertices into an offscreen four-sample WebGPU render target, blends premultiplied source-over, resolves to RGBA8 and reads back to CPU memory.

The ellipse check keeps the transformed local-axis limits and also bounds the full projected diameters using `hypot(a*w, c*h)` and `hypot(b*w, d*h)`, plus the projected stroke width on each output axis. A 400×400 ellipse sheared by `[1, 0, 1, 0.25, 0, 0]` exceeds 512 px and the test requires whole-scene Canvas fallback.

The fallback callback renders a complete Canvas frame. Schema and geometry rejection affect the current frame. Missing WASM, a missing adapter, runtime failure and device loss disable the GPU path for the session. The release test injects missing WASM, absent GPU, unsupported data, submission failure and in-flight loss with a late result. The Electron harness exercises real device loss by destroying the device after the render runs and rechecking fallback.

## Reproduce

From the repository root, on a desktop session with Electron and WebGPU available, run:

```sh
(cd rust && export PATH="$HOME/.cargo/bin:$PATH" && cargo fmt --all -- --check && cargo clippy --workspace --all-targets --all-features --locked -- -D warnings && cargo test --workspace --locked) && node scripts/rust/m4/test.mjs
node scripts/rust/m4/test.mjs --record
```

The first command prints evidence without changing the archive. The second records it in [m4-bench.json](m4-bench.json). The harness builds with rustup 1.99.0 and wasm-bindgen 0.2.117, uses a temporary Electron profile, keeps renderer sandbox and context isolation enabled, and blocks non-file requests. Both benchmark arms use the pilot bundle's static equivalents of Koota 0.6.6's four generated column accessors so the harness can run under its CSP. This affects how closely the timings represent production.

The production Canvas oracle runs `renderSystem` in `offline-video` mode with a nontransparent preview background configured, so an accidental realtime render fails the transparent pixel assertion. The integer rectangle matched exactly and its expired sibling remained clear. The overlap fixture passed across the full frame, with at most one byte of error per channel where Canvas alpha was nonzero and exact clear pixels. At the overlap sample, Canvas returned premultiplied RGBA `[64, 0, 128, 192]` and WebGPU returned `[64, 0, 128, 191]`. The transformed ellipse and path cleared the 0.99 per-channel SSIM gate at a minimum of 0.99396. The edge mean maximum channel error was 6.20 bytes, with a maximum of 70. The interior maximum was one byte and the clear-region maximum was zero.

The benchmark captured three warmups and 20 timed pairs per fixture with alternating arm order. GPU timing includes snapshot, encoding, tessellation, submission and readback. Canvas timing includes production render and CPU pixel extraction. The first GPU frame took 39.8 ms, including 2.1 ms WASM initialization and 17.8 ms WebGPU setup. The first Canvas frame took 30.2 ms.

| Fixture | Canvas p50 / p95 (ms) | GPU p50 / p95 (ms) |
| --- | ---: | ---: |
| Integer rectangle | 0.10 / 0.20 | 0.80 / 1.20 |
| Overlap | 0.10 / 0.20 | 0.80 / 1.60 |
| Ellipse and path | 0.20 / 0.40 | 0.95 / 1.40 |

These small readback workloads show higher GPU wall time. Preview/export integration, larger workloads and other platforms remain open.

Rust workspace format, Clippy and tests passed. The existing M3 suite, M1 native/WASM parity and DAPI checks ran separately. The M3 workspace entries were preserved. Adding `orbital-render` changed the lock SHA-256 from `08117d61d4d407f121a4f96c555443406bbf16d85404e0c4daa1c272aa44750d` to `9e3a58869c61ff74d9f519d37a03f4a064a6a686412fc82a5917b7b9ceb0f917`, with no new registry dependencies. Rollback is to stop invoking the experimental harness. Production continues to use its Canvas renderer.
