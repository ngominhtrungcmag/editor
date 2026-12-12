# BYOK CLI and MCP transport rollout

Keep the macOS transport working throughout rollout. The editor uses a separate credential path. A supported editor vault alone does not qualify an agent transport. Linux support is experimental pending native validation. Keep Windows disabled until its gates pass.

## Linux

Use a filesystem Unix socket at `$XDG_RUNTIME_DIR/diffusionstudio/byok.sock`. The [XDG specification](https://specifications.freedesktop.org/basedir-spec/latest/) requires a private user-owned runtime directory with mode 0700 and local filesystem semantics. Fail closed when the variable is absent or invalid.

- Share discovery between Desktop and CLI in [byok-socket.ts](../../packages/dapi/src/byok-socket.ts). Reuse canonical path, ancestor, ownership, file type, byte length and permission checks. Preserve 0700 for the app directory and 0600 for the socket. The current 103-byte cap fits [Node's typical Linux limit](https://nodejs.org/api/net.html#ipc-support). Never truncate or switch to an abstract address.
- Require the [vault](../../apps/desktop/src/credentials/vault.ts) to report encryption available and an approved Linux backend. Test libsecret and KWallet. Reject unknown backends and [Electron's unprotected basic_text fallback](https://www.electronjs.org/docs/latest/api/safe-storage).
- Test missing and relative roots, overlong paths, symlinks, unsafe owners or modes, stale sockets, concurrent launches and cleanup. Verify denial from another OS user and recovery after a session restart.

## Windows

Use a local named pipe only after both peers can verify the intended user and session. [Node's IPC listen options](https://nodejs.org/api/net.html#serverlistenoptions-callback) do not expose an explicit Windows security descriptor. Review a native implementation or binding before enabling the feature.

- Create the listener with a restrictive [DACL scoped to the logon SID](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights). Grant only required data rights. Avoid granting clients permission to create pipe instances.
- Use [first-instance protection and remote-client rejection](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createnamedpipea). Verify server identity before sending any request. Refuse unexpected pre-existing endpoints. Require the encrypted vault.
- Test a second user, a different logon session, remote clients, an occupied pipe name and restart. Verify rejected requests cause no credential lookup, provider call or asset import.

## Release checks on each OS

Run Desktop, CLI and MCP with a mocked provider. Prove a permitted request imports once into its original project. Disable agent access and verify denial. Check Cloud mode, unavailable storage and listener failure separately. Verify BYOK never falls back to loopback TCP and that errors expose no credential data. Keep Desktop startup, Settings status, CLI discovery and [CLI/MCP documentation](CLI-MCP.md) consistent with tested support. Record the OS, storage backend and test results before release.
