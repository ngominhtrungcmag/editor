# BYOK implementation plan

## Deliverable boundaries

This plan is for Milestone 1. Work is split so credential ownership and provider integration remain independently reviewable.

| Workstream | Owned area | Required result |
| --- | --- | --- |
| Provider adapters | `packages/ai-providers` | Registry, capabilities, credential interfaces, normalized jobs, Google/fal adapters, mocked HTTP lifecycle tests |
| Vault | `apps/desktop/src/credentials`, trusted main IPC files | `safeStorage` vault, atomic versioned format, masked summaries, sender/payload validation, provider isolation and per-provider CLI/MCP opt-in storage |
| Integration | desktop DAPI, provider gateway, web DAPI, CLI/MCP, asset import, manifests/lockfile | Explicit routing, private Unix socket and stdio proxy, output binding, preserved Cloud/local behavior |
| Documentation | `docs/byok` | Architecture, security, roadmap, upstream procedure, and this plan |

## Ordered slices

1. Freeze the shared registry contract and capability metadata. Keep provider IDs and model IDs out of UI assumptions.
2. Mock non-generation key validation for both adapters. Implement and test Google unary WAV and fal queue submit/status/result/cancel adapters with fixed hosts, normalized errors, timeouts, URL validation, byte caps, and no ambiguous retry.
3. Implement the main-process vault. Reject insecure Linux `basic_text`, malformed payloads, untrusted senders, and cross-provider reads. Return only masked summaries.
4. Add the main-process provider gateway and `byok:<uuid>` job map. Bind destination and project identity at submission, preserve state across renderer reload, and expire jobs at restart.
5. Add explicit DAPI provider routing. Reject BYOK at the legacy loopback endpoint, opt-in off, `estimate`, and `maxCredits` before any file, asset, upload, or network work.
6. Add the user-private Unix socket and CLI/MCP stdio proxy. Main owns creation and cleanup. Both sides verify owner, path type, `0700` directory, `0600` socket, path length, stale-socket safety, and absence of TCP fallback.
7. Connect capability-aware settings and generation controls to the registry. Show price as unavailable for BYOK and expose masked credential state. Import validated provider bytes through existing output and asset-library boundaries. Test project switching, malformed bytes, and metadata preservation.
8. Run regression checks and security review before any live provider test.

## Acceptance matrix

- Registry and adapters: package tests cover capabilities, credentials, mocked provider requests, polling, cancellation, malformed URLs, invalid bytes, timeouts, and rate limits.
- Credential safety: vault/IPC tests prove no raw key reaches renderer, project files, logs, MCP results, or error replies.
- Routing: BYOK tests prove zero Cloud tRPC calls and no Cloud fallback. Existing Cloud/local tests remain green.
- Local access: socket tests prove opt-in, ownership/mode/path checks, stale-socket handling, unexpected TCP listener rejection, and stdio proxy routing.
- Output: import tests prove bytes enter the existing asset library, preserve metadata, and remain editable.
- Baseline: run `npm run check`, `npm run lint`, `npm run test`, and `npm run build`. Report known baseline failures without masking them.
- Baseline reported by the manager before edits: web and desktop builds passed, lint passed with three existing warnings, encoder check failed on `showSaveFilePicker` types, and desktop tests had three watcher failures. Re-run the checks after integration to identify regressions.
- Live smoke: record as blocked until credentials and explicit user permission exist.

## Risks and decisions

The main-process boundary is deliberate because renderer configuration and Vite runtime data must never carry provider keys. The private Unix socket is required for local BYOK because the existing loopback listener has Host checks but no per-client authorization. A provider failure cannot fall back to Cloud because that would hide routing errors and alter credit semantics. Durable recovery, browser BYOK, streaming, and broad catalogs require a later design review.
