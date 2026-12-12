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

## Milestone 3 — more models with your own keys (mocked only; no live provider call)

| Part | State | Verified by |
| --- | --- | --- |
| Catalog: `models[]` per provider (first = default), `defaultModel`/`findModel`; gateway, DAPI, CLI (`--provider` with or without a model) and MCP route by model id; an unknown model for a provider is `invalid-input` | Done | `adapters.test.ts` (lookup), `gateway.test.ts` (routing), CLI `byok.test.ts` |
| ElevenLabs Eleven Music (`music_v1`, `POST /v1/music`, prompt + 3 to 600 s, MP3) | Done, mocked only | Adapter tests: success, length bounds, provider error, invalid and oversized answers |
| ElevenLabs sound effects (`eleven_text_to_sound_v2`, `POST /v1/sound-generation`, prompt + 0.5 to 30 s + loop, MP3) | Done, mocked only | Same |
| fal FLUX.2 Klein 9B Edit (`fal-ai/flux-2/klein/9b/edit`, 1 to 4 input images as data URIs, queue) | Done, mocked only | Adapter tests: success and poll, image count/type/size caps before any request; gateway and socket tests |
| Apple upscale (`apple-upscale`, VideoToolbox super resolution, macOS 26+, PNG out; 4x only on the Mac tested) | Done; helper smoke-tested on a 64x64 PNG (to 256x256, no network); app path mocked | `apple-ai.test.ts` (status `upscale`, subcommand), adapter tests |
| Input images: editor bytes over IPC; socket file paths read by main only inside the project folder (or an explicit absolute path with no project), type and size checked | Done | `byok-images.test.ts`, `byok-server.test.ts` (outside-project, symlink and non-image refused), `ipc.test.ts` |
| `input` (model id + request fields, no keys or bytes) on the job view and `ByokImportRequest`, for rerun and reuse | Done in main; the web storing it is separate | `gateway.test.ts` |

## Milestone 2 — product integration

| Part | State | Verified by |
| --- | --- | --- |
| Structured failure reasons (`ByokError.reason`: no-credential, agent-access-off, invalid-credential, rate-limited, provider-failed, submit-unknown, not-found, unsupported, invalid-input) carried over desktop IPC as `code`; CLI/MCP codes unchanged | Done | `gateway.test.ts`, `ipc.test.ts`, `main-manager.test.ts` |
| `BYOK_JOBS` (this session's editor jobs, with bound project and time) and `BYOK_AGENT_STATUS` (macOS support, socket listening) | Done | `ipc.test.ts`, gateway list tests |
| Recovery when a project opens: results waiting for it are imported, its queued/running jobs are resumed; other projects' jobs are never touched | Done | `apps/web/src/lib/byok.test.ts`, fal restart recovery tests |
| Generator: provider list refreshed on open, "Saves to <project>", live status (aria-live), errors with an action (role=alert); a paid submit is never retried from the UI | Implemented | Typecheck, lint, build, `describeByokError` tests. Not yet exercised by hand in the running app |
| Settings: agent-socket state and platform support, last test result with time, focus and announcements after save/remove, "This session's BYOK jobs" list | Done | Exercised in the dev app (isolated profile, mock keychain, no provider calls): save, replace, enable/disable, agent access, fal test, remove dialog, empty jobs list. Fixed: enabled/disabled text not updating, focus lost after save/remove |

## Reliability and agent settings

- Safe GET requests retry up to twice within the original timeout. Paid submissions are sent once. See [local diagnostics](CLI-MCP.md#local-diagnostics) and [provider smoke checks](SMOKE.md).
- Desktop Settings → Agents lists Claude Code, Codex, Antigravity, OpenCode 2 and Pi. Disabling an agent blocks new turns and keeps chat history. Local model selection stays in the composer.

## Limits

- CLI/MCP BYOK supports macOS and has experimental Linux support. Linux tests exercised Unix sockets on macOS with a simulated platform. Native Linux and Windows checks are pending. See [platform gates](PLATFORMS.md). The editor path works wherever the vault has secure storage; standalone web BYOK is not supported.
- fal jobs targeting a project library recover across restart for both editor and opted-in agent calls. The private checkpoint holds the queue reference and original project ID and path. It excludes credentials, auth headers, prompts and input bytes. Completed media stays until import or expiry, with up to 24 MiB of media per job, 8 jobs, and a 7-day TTL. Other providers and fal jobs targeting disk still expire on restart.
- fal keys cannot be checked without a paid request: "Test connection" says so.
- BYOK cost is not verified and is always reported as unavailable.
- Live smoke tests are blocked until credentials and permission to spend are given.

## Use it

Editor: Settings → AI Providers → paste the key → Save → Test connection. In the AI Generator pick the provider; the result lands in the project library and on the canvas.

CLI and MCP (macOS or experimental Linux, after enabling "Allow CLI and MCP agents" for the provider): see [CLI-MCP.md](CLI-MCP.md).
