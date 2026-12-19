# Sidecar boundary checkpoint

This checkpoint records the existing Rust and Bun split for the next migration
slice. It does not change the RPC protocol or lifecycle behavior.

## Ownership

`apps/desktop-tauri2/src/sidecar.rs` owns the process boundary. `Supervisor`
validates the method allow-list, serializes bounded JSON-RPC frames, starts and
reaps the child, enforces deadlines, and maps transport or protocol failures to
the Rust `Error` enum. The `Mutex<Option<Session>>` is the single transport
owner, so a concurrent call returns `Busy` instead of entering the same child.

`apps/desktop-tauri2/sidecar` owns Agent Chat, MCP, settings and BYOK business
logic. Rust remains the Keychain and document-scope authority. Reverse handlers
are supplied per call and must be bounded, nonblocking and non-reentrant.

## Cancellation and recovery

- `Supervisor::shutdown` sets the closed flag before taking the session. An
  in-flight deadline observes the flag and returns `Closed`, then the child is
  reaped through `Session::shutdown`.
- A transport, protocol or timeout failure retires the session. A timeout with
  an unconfirmed paid reference keeps the session and marks
  `paid_recovery_lost`, which fails closed for later paid BYOK requests and
  requires checkpoint confirmation before normal Quit handling can continue.
- `desktop.byok` is the only method gated by `paid_recovery_lost`. MCP and
  Agent Chat cancellation remain transport cancellation at the Rust boundary,
  while job cancellation is handled by the Bun BYOK layer.

## Verification

The focused Rust sidecar suite covers lazy reuse and shutdown reaping, stateless
MCP reaping, startup invalidation, loopback endpoint validation, in-flight
shutdown, handshake rejection, paid transport loss, local frame limits and
crash/timeout replay protection. Run it with

```text
cargo test --locked --bin orbital-desktop-tauri2 sidecar::tests
```

The existing suite is the evidence for this checkpoint. The next sidecar slice
can move individual RPC helpers only after preserving these ownership and
failure mappings.
