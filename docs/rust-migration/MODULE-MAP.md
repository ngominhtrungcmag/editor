# Math ABI 1

Source under packages/runtime/src/math remains unchanged. Rust functions live in rust/crates/orbital-math/src/lib.rs. Matrices use a,b,c,d,e,f. Points use x,y. Decomposition uses x,y,rotation,scaleX,scaleY,skewX,skewY. Angles in degrees. Bounds use minX,minY,maxX,maxY.

| Oracle | Rust in corresponding order |
|---|---|
|common.ts · degToRad, radToDeg, clamp|deg_to_rad, rad_to_deg, clamp|
|matrix2d.ts · identity2D, compose2D, multiply2D, translate2D, rotate2D, scale2D, skew2D, decompose2D|identity, compose, multiply, translate, rotate, scale, skew, decompose|
|aabb.ts · aabbFromTransformedRect, aabbsIntersect, rectToQuad, transformPoint, invert2D, pointInQuad, quadsIntersect, quadContainsQuad, quadCenter|transformed_aabb, aabbs_intersect, rect_to_quad, transform_point, invert, point_in_quad, quads_intersect, quad_contains_quad, quad_center|

The rust-bridge instance accepts separate Float64Array buffers. compose2DBatch packs x,y,rotation,scaleX,scaleY,pivotX,pivotY,skewX,skewY and returns six matrix values per row. transformedAabbBatch packs matrix,w,h and returns four bounds. Validation rejects mismatched strides, lengths and shared backing buffers. Bindgen copies the input and returns an owned array. Copy to caller output only after shape validation. Failed initialization, ABI mismatch, trap or output shape failure leaves TS active for the instance. No asynchronous entity writes.

Run `node tests/parity/oracle.mjs /tmp/oracle.json` for the tagged TS dump. Seed 1729 and SHA-256 pinned in the generator. Finite tolerance is 1e-9 + 1e-9 × abs(expected), signed zeros and nonfinite values checked separately. Never update the digest from Rust. Inverse divides by determinant even when singular. Quad intersection tests vertex containment. The existing ray test determines boundary inclusion.

## M2 module boundaries

| Module | Current path and checked contract |
| --- | --- |
| Timeline | `apps/web/src/engine/timeline`. Pointer coordinates are in device pixels. Previous-frame encounter order controls the primary hit and passthrough preserves membership. Exact snapshots cover layout, collapsed groups, viewport, row heights, snap ties, overlap, trim and split. |
| Transform and visibility | `packages/runtime/src/systems/{transform,playback}.ts`. The oracle records ordered IDs, parents, matrices, bounds, visibility and clip placement while existing Koota systems own updates. |
| Motion | `packages/runtime/src/systems/motion.ts`. Keyframe sampling and custom Anime.js ticks remain on the TS path. |
| Audio | `apps/web/src/engine/silence/detect.ts` and `packages/assets/src/derive/waveform-worker.ts`. Existing workers own decoding, filter history, aggregation and output buffers. Exact comparisons cover waveform bytes, envelope bytes and silence endpoints. |

All four retain their TypeScript execution and existing data contracts. [Oracle and checkpoints](m2-oracle.md) · [Module decisions](m2-results.md).
