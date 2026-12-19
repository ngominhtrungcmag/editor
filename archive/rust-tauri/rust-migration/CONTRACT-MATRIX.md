# Tauri desktop contract matrix

Snapshot taken from the current `feat/rust-foundation` baseline. The shared
TypeScript map is the Electron-compatible contract. `tauri-desktop.ts` carries
the smaller Tauri project-navigation adapter, and `bridge.rs` is the runtime
authority for envelope validation, admission, filesystem policy and native
side effects.

## Sources and boundaries

| Layer | Source | Responsibility | Boundary |
| --- | --- | --- | --- |
| Shared contract | `packages/desktop-host/src/main-channels.ts` (`MAIN_CHANNELS`, `MainRequestMap`, `MainReply`) | Names, request payloads and renderer-visible response shapes shared by desktop hosts | Does not describe Tauri-only document handoff or legacy project helper channels |
| Tauri renderer adapter | `apps/web/src/lib/tauri-desktop.ts` (`ProjectChannels`, `invokeTauriMain`) | Tauri-only calls, document token envelope, reply shape and project revision invalidation | Casts the native reply data after validating the generic envelope |
| Tauri ingress | `apps/desktop-tauri2/src/bridge.rs:1879-2009` (`main_request`) | Local-main-webview origin/label check, request id/channel limits, chunk limits, admission and queueing | Rejects malformed or stale requests before the worker |
| Tauri worker/session | `apps/desktop-tauri2/src/bridge.rs:2018+` (`Session::request`, `Session::dispatch`) | Single-writer project state, navigation, compiler, watcher, DAPI and media operations | Keeps project state on `orbital-project` and applies document admission |
| Credential and BYOK policy | `apps/desktop-tauri2/src/vault.rs`, dispatched at `bridge.rs:2485-2504` | Keychain access, provider allow-list, AI source and private-agent policy | Rust owns secret material and only returns masked/status data |
| Apple AI | `apps/desktop-tauri2/src/apple_ai.rs`, admitted async path at `bridge.rs:1059-1077` | Native capability checks and asynchronous Apple AI calls | Requires an admitted current document and never runs from an untrusted webview |
| Services/MCP/CLI | `apps/desktop-tauri2/src/services.rs`, routed through `sidecar::Supervisor` at `bridge.rs:2505-2564` | Local service discovery, MCP/CLI settings and sidecar RPC | Transport failures become bounded user-facing errors |

## Channel groups

| Group | Shared TypeScript contract | Rust dispatch / response authority | Security or lifecycle condition |
| --- | --- | --- | --- |
| Project identity and navigation | `PROJECTS_*` entries in `main-channels.ts:361-465` | `projects:create`, `open-recent`, `find-moved`, `switch`, save/move and filesystem arms in `bridge.rs:2100-2449`, `bridge.rs:2565+` | Candidate selection, `Project::authorize`, native confirmation, document token admission and rollback on failed navigation |
| Project switch handoff | Tauri-only `ProjectChannels` in `tauri-desktop.ts:57-73` | `ProjectSwitch { dir, chat_handoff }` at `bridge.rs:80-83,2375-2448` | `chatHandoff` is an optional UUID used only in the new document URL. `switch-cancel` clears the candidate. |
| Source edits and compile | `PROJECTS_WRITE`, `PROJECTS_COMPILE` | `Session::dispatch` and `compiler::run` | Approved snapshot and trust checks remain in the worker. Compiler result is `{ok, code}` or a bounded error. |
| Watcher events | `PROJECTS_WATCH`, `PROJECTS_UNWATCH`, `PROJECTS_CHANGED` | `Session::watch` and `changed` | Event is scoped to current watch id and project directory, and stale events are ignored. |
| Files and transfers | `FILE_TRANSFER`, `FILE_WRITE_*`, project FS entries | ingress chunk guard plus worker transfer/write handlers | 1 MiB encoded chunk cap, scoped `Folder`, one-time grants and cancellation preserve file integrity. |
| Apple AI | `APPLE_AI_STATUS`, `APPLE_REMOVE_BACKGROUND`, `APPLE_TRANSCRIBE` at `main-channels.ts:248-268` | admitted async Apple AI branch and `apple_ai.rs` | Current document admission, capability and AI-source checks. |
| Credentials and BYOK | credential and BYOK entries at `main-channels.ts:247-304` | `vault::dispatch`, `vault::byok_request`, `PrivateAgent` | Keychain stays in Rust, provider allow-list and fail-closed BYOK policy. Raw keys are not returned or logged. |
| Agent Chat, MCP and CLI | `AGENT_CHAT_ENDPOINT`, `MCP_*`, `CLI_*` | `Supervisor` and sidecar RPC at `bridge.rs:2505-2564` | Endpoint and sidecar errors are bounded. Token-bearing endpoint data is not logged. |
| Auth, analytics, window and logs | shared entries at `main-channels.ts:306-360` | `Session::dispatch` plus auth/window handlers | Origin and window label checks happen before dispatch. Consent and callback values remain explicit payloads. |

## Verified drift and intentional divergence

- `apps/web/src/lib/tauri-desktop.ts` previously declared
  `projects:switch` as `{ dir: string }`, while `bridge.rs` already accepts the
  optional `chatHandoff` UUID used by `apps/web/src/projects/host.ts`. The Tauri
  adapter now declares `chatHandoff?: string`; this is a type-only correction
  and keeps the wire payload unchanged.
- `projects:switch`, `projects:switch-cancel`, `projects:current`, recent
  helpers and `dapi:open` are Tauri adapter channels and are intentionally not
  added to `MainRequestMap`, which documents the Electron-compatible surface.
- `Uint8Array` payloads in the shared map are serialized by the existing Tauri
  invoke path. The native ingress still applies its explicit base64/chunk
  limits and rejects invalid payloads before the worker.
- Apple AI and BYOK have shared names and response types, but their security
  gates are Rust-only. The shared map does not grant filesystem, Keychain or
  private-agent access.

## Contract test points

Existing focused tests cover the corrected switch payload and failure paths in
`apps/web/src/projects/host.test.ts`, plus Rust admission, switch/reopen,
compiler, watcher, DAPI and vault tests under `apps/desktop-tauri2`. A future
schema test should generate request cases from `MainRequestMap` and assert that
Rust continues to reject unknown fields and stale document tokens.
