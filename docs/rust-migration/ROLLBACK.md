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
