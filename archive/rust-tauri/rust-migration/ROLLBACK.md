# Opt-in and rollback

Only use a disposable profile. In editor DevTools run

```js
localStorage.setItem('dspro.ui.experimental.rust.math', JSON.stringify({value:true}))
location.reload()
```

Inspect the local experimental.rust.math console record for state, backend, reason, build hash, fallbacks and verified. Missing artifacts should yield TypeScript. Disable and reload with

```js
localStorage.removeItem('dspro.ui.experimental.rust.math')
location.reload()
```

No project migration or file recovery required. To omit the pilot bytes use a clean stable build without generated bindings. For the unsigned macOS smoke test with the usual desktop public client settings, use Node 24 and run

```sh
npm run rust:build:wasm
env -u APPLE_ID SKIP_SIGN=1 npm run package --workspace=@diffusionstudio/desktop
entry=$(find apps/desktop/out -path '*/Resources/app/web/index.html' -print -quit)
test -f "$entry" && node_modules/.bin/electron scripts/rust/smoke.cjs "$entry"
```

Observed off with zero loader requests, active and verified on opt-in, one TypeScript fallback with verified output when the actual chunk was blocked, then zero requests after removal. Node parity also forces a real malformed Wasm compilation and a Rust panic in the test-only probe, with repeated calls staying on TS. User projects and provider traffic are outside this pilot.

## M2 candidate rollback

The M2 candidate is a local TypeScript pointer change. To reproduce the baseline, use the frozen pointer in a separate copy or reverse [the final pointer patch](m2-second.patch) in a copy whose pointer blob is `e4df0b2be0371f88af7d425dd15dcad9d9f31e70`. Preserve the pinned M1.5 reconciler. The existing M1 math opt-in removal and one-shot TypeScript fallback passed in Chrome and Electron. The extended M2 lifecycle gate remains FAIL independently of that rollback check. [Reproduction](m2-reproduce.md).

## M3 and M4 pilot rollback

Stop invoking the M3 and M4 harnesses. They create no project state and require no settings changes. M3 reaps the child on cancellation, timeout or protocol failure and discards stale replies. M4 uses a complete Canvas frame on scene rejection and keeps Canvas active for the session after GPU initialization or runtime failure, including device loss. [M3 failure behavior](m3-pilot.md#boundary-and-verification) · [M4 fallback behavior](m4-pilot.md#boundary-and-rendering).

## December 13 pilot rollback

| Harness | Return path |
| --- | --- |
| M2.05 retention | Stop the profiling harness and keep the production TypeScript path. The current-freeze pointer arms are disposable copies. The measurement introduced no production fix. Keep private snapshots local. |
| M3 codec spike | Stop the comparison harness. Existing Mediabunny probe continues to own DAPI metadata. |
| M3 streaming | Stop the streaming harness. Cancellation and deadline reap the child, and stale project/revision or file results are discarded. Use the existing TypeScript audio path. |
| M3 desktop adapter | Stop the fixture-only desktop harness. An eligible probe falls back to TypeScript once on worker failure and disables further native attempts for the adapter instance. Stale replies are discarded. Unsupported operations use the existing handlers. |
| M4 paint, text and performance | Stop the offscreen harnesses. Rejected paint, unsupported or unready text, v1 capability failures and device loss select complete Canvas frames in the exercised cases. The performance harness invalidates GPU measurements and parity on unexpected Canvas fallback. Its lifecycle check verified a complete Canvas frame after device loss, WebGPU after explicit reset, resize, project switching and disposal. |

These pilots run by explicit harness invocation. Rollback requires no production setting change or project migration. [Evidence by harness](evidence/oxide-20261213/README.md).

## December 13 gate follow-up rollback

- **Koota correction.** Reverse only the reviewed incremental SparseSet hunks in `patches/koota+0.6.6.patch` and retire the focused regression with that delta. Verify the current patch preimage before editing. Preserve the prior Koota patch and reinstall the locked 0.6.6 package with that prior patch in a disposable copy before restoring any installed dependency. The measured ESM rollback target is the before blob `16e30818d6a42720cd3714e168c53871ae7212f0`. The pointer and reconciler pins are independent of this rollback. [Before and after input hashes](evidence/oxide-gates-20261213/provenance.json).
- **M3 media.** Stop the independently invoked codec, streaming or fixture-adapter harness as applicable. The streaming host discards stale and invalid results and reaps cancelled or timed-out workers. The desktop probe uses one-shot TypeScript fallback on recoverable worker failure. [M3 run evidence](evidence/oxide-gates-20261213/README.md#m3-media).
- **M4 graphics.** Stop the individual offscreen harness. The real device-destroy test produced a full Canvas frame with reason `device-lost` and explicit reset restored GPU rendering. The separate regression verifies that a lost device aborts GPU sampling and parity, and that capture reads the current frame after GPU surface reuse. [M4 run evidence](evidence/oxide-gates-20261213/README.md#m4-graphics).
