# BYOK Milestone 1 status

Verified on `feat/byok` with mocked providers only. No live Google or fal request has been made.

| Part | State | Verified by |
| --- | --- | --- |
| `packages/ai-providers`: catalog, Google Gemini 3.8 Flash TTS (unary WAV), fal FLUX.2 Klein 9B (queue) | Done | 26 adapter tests: WAV/image validation, fal URL and media-host checks, cancel mapping, timeouts, rate limits, missing key |
| Vault (`apps/desktop/src/credentials`): Electron `safeStorage`, masked summaries, trusted-sender IPC, per-provider agent opt-in (default off), Linux `basic_text` refused | Done | 10 vault/IPC tests |
| Private macOS socket (`packages/dapi/src/byok-socket.ts`, `apps/desktop/src/dapi/byok-socket.ts`) | Done | 11 socket tests incl. HTTP round trip, stale socket, insecure modes/symlinks |
| Gateway in Electron main (`apps/desktop/src/ai-providers`): `byok:<uuid>` jobs keep provider and the project bound at submit; no retry of a paid submit; no Cloud fallback; jobs are visible only to the caller kind that started them (editor or agent) | Done | gateway, IPC and end-to-end tests (`gateway.test.ts`, `ipc.test.ts`, `e2e.test.ts`) |
| DAPI routing: BYOK refused on the legacy TCP endpoint; served on the socket with opt-in; `estimate`/`maxCredits` refused before any credential, file, renderer or network use; unknown/expired ids are BYOK not-found | Done | `byok-server.test.ts`, `e2e.test.ts` |
| Asset import: renderer `byok_import` stores files into the bound project's library (job id tagged, idempotent) and refuses any other project; files wait (`pendingProject`) until it is reopened | Done | `apps/web/src/dapi/handlers/byok.test.ts`, gateway project-switch tests |
| Settings → AI Providers (save, replace, remove, enable, agent access, test connection) and the AI Generator provider picker (catalog-driven fields, "Cost unavailable", results placed on the canvas like Cloud ones) | Implemented | Typecheck, lint, web and desktop builds. Not yet exercised by hand in the running app |
| CLI (`--provider`, `job byok:<uuid>`) and `diffusion mcp` over the private socket, fail closed, no TCP fallback for BYOK | Done | 11 CLI tests; `e2e.test.ts` drives the CLI's socket transport against the real desktop DAPI server |
| ElevenLabs (`eleven_multilingual_v2`, unary MP3, premade voices by name, key check via `GET /v1/models`) | Done, mocked only (no live ElevenLabs call) | ElevenLabs adapter tests, gateway `speech.mp3` test |
| Cloud and local paths | Unchanged | Existing dapi, desktop, agent-chat tests; TCP session still forwards Cloud tools |

## Milestone 2 — product integration

| Part | State | Verified by |
| --- | --- | --- |
| Structured failure reasons (`ByokError.reason`: no-credential, agent-access-off, invalid-credential, rate-limited, provider-failed, submit-unknown, not-found, unsupported, invalid-input) carried over desktop IPC as `code`; CLI/MCP codes unchanged | Done | `gateway.test.ts`, `ipc.test.ts`, `main-manager.test.ts` |
| `BYOK_JOBS` (this session's editor jobs, with bound project and time) and `BYOK_AGENT_STATUS` (macOS support, socket listening) | Done | `ipc.test.ts`, gateway list tests |
| Recovery when a project opens: results waiting for it are imported, its queued/running jobs are resumed; other projects' jobs are never touched | Done | `apps/web/src/lib/byok.test.ts` |
| Generator: provider list refreshed on open, "Saves to <project>", live status (aria-live), errors with an action (role=alert); a paid submit is never retried from the UI | Implemented | Typecheck, lint, build, `describeByokError` tests. Not yet exercised by hand in the running app |
| Settings: agent-socket state and platform support, last test result with time, focus and announcements after save/remove, "This session's BYOK jobs" list | Done | Exercised in the dev app (isolated profile, mock keychain, no provider calls): save, replace, enable/disable, agent access, fal test, remove dialog, empty jobs list. Fixed: enabled/disabled text not updating, focus lost after save/remove |

## Limits

- macOS only for CLI/MCP BYOK. The editor path works wherever the vault has secure storage; standalone web BYOK is not supported.
- Jobs live in memory: an app restart expires them (not-found). A fal job started from the editor is only advanced while the editor polls it.
- fal keys cannot be checked without a paid request: "Test connection" says so.
- BYOK cost is not verified and is always reported as unavailable.
- Live smoke tests are blocked until credentials and permission to spend are given.

## Use it

Editor: Settings → AI Providers → paste the key → Save → Test connection. In the AI Generator pick the provider; the result lands in the project library and on the canvas.

CLI and MCP (macOS, after enabling "Allow CLI and MCP agents" for the provider): see [CLI-MCP.md](CLI-MCP.md).
