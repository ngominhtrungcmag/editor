# BYOK architecture

## Status

Milestone 1 is implemented on the `feat/byok` branch and verified with mocked providers only. [STATUS.md](STATUS.md) lists what is done, how it was verified, and what is still open. The dependency map below records the pre-BYOK baseline the design started from; "planned" there now means implemented as described unless STATUS.md says otherwise.

## Scope and support

Milestone 1 targets two independently routed provider capabilities.

| Provider | Capability | Provider operation | Output |
| --- | --- | --- | --- |
| Google Gemini | text to speech | Gemini Interactions unary audio request using `gemini-3.8-flash-tts` | RIFF WAV, 24 kHz mono 16-bit PCM by default |
| fal.ai | text to image | `fal-ai/flux-2/klein/9b` queue request | Image bytes after validated result download |

A provider offers several models (`models[]`, the first is its default); later milestones added ElevenLabs music and sound effects, fal image edit and Apple upscale (see [STATUS.md](STATUS.md)). The shared registry holds provider IDs, model IDs, and capability metadata. BYOK cost estimates are unavailable in Milestone 1. UI code must not hardcode a provider catalog. Streaming Gemini audio, broad model catalogs, budgets, durable job recovery, and standalone browser BYOK are deferred.

## Repository dependency map

- Existing Generate callers in `apps/web/src/dapi/handlers/generate.ts` keep the local branch and authenticated Cloud branch. BYOK is selected explicitly at this DAPI boundary and never falls through to Cloud.
- `apps/web/src/dapi/lib/outputs.ts` remains the destination decision and `storeAt` boundary. `apps/web/src/engine/generate/run.tsx` continues to import successful results and preserve generation metadata.
- `packages/assets/src/library.ts` remains the asset import/store boundary. Provider URLs are not passed into generic presenters or treated as project assets.
- `packages/dapi/src/tools/generate.ts` remains the Cloud-compatible shared schema. Provider-aware additions must preserve the current Cloud `generate` shape.
- `apps/desktop/src/dapi/http.ts` remains the legacy loopback HTTP/MCP listener. It binds to `127.0.0.1:3274/mcp` with Host checks and MCP session tracking. The planned BYOK integration preserves legacy Cloud/local access and rejects BYOK requests on this listener.
- `apps/desktop/src/dapi/server.ts` and the CLI/MCP path expose provider metadata and machine-readable job results only after the shared registry contract exists.
- `apps/desktop/src/preload.ts` and `apps/desktop/src/main-manager.ts` remain narrow typed IPC surfaces. The dedicated save IPC is the only ingress for a new key. Saved keys stay in main.
- `apps/web/src/lib/api.ts` remains the Cloud-only authenticated tRPC client and is not repurposed for browser BYOK.
- `apps/desktop/src/dapi/present.ts` currently supports URL fetching. The planned BYOK branch passes validated bytes to the presenter and preserves caller-selected absolute outputs for opted-in local clients.
- `apps/cli/src/index.ts` uses the shared catalog for tool descriptions and model choices. `apps/cli/src/cli-client.ts` and `apps/cli/src/mcp-proxy.ts` currently connect to the legacy endpoint. The planned stdio proxy advertises the provider registry and routes BYOK calls to the private socket.
- New `packages/ai-providers` owns normalized jobs, capability metadata, credential interfaces, provider registry, and Google/fal adapters.

## Runtime paths

Cloud requests use the existing renderer authentication, tRPC, upload, and credit semantics. Local requests keep their existing path. BYOK requests use this sequence.

```text
Generate caller
  -> explicit provider selector at DAPI
  -> main-process provider gateway
  -> packages/ai-providers registry and adapter
  -> provider-native request/poll/cancel
  -> validated bytes
  -> existing output destination and asset library
```

Desktop credentials are stored and decrypted only in the Electron main process with `safeStorage`. The renderer receives masked summaries. A renderer password field sends a key through one dedicated save IPC call and clears it immediately.

Local CLI/MCP BYOK uses an OS-user-private Unix domain socket. Main creates and owns the directory and socket, validates ownership and permissions, and removes its socket during shutdown. The CLI/MCP stdio proxy verifies the same path before every connection and forwards calls over that socket. There is no TCP fallback and no bearer token containing a provider key. The existing loopback TCP endpoint remains separate for Cloud/local tools.

A main-process job ID has the `byok:` prefix and a UUID. Its adapter ID, upstream request ID, destination, project identity, and original session remain together in a main-process map. Renderer reload does not move a result to a different project. App restart expires active in-memory BYOK jobs until durable recovery is designed.

## Boundaries and invariants

- BYOK selection is explicit. Local CLI/MCP access additionally requires per-provider opt-in. Missing credentials, disabled opt-in, unsupported capability, `estimate`, and `maxCredits` requests fail before file resolution, uploads, or provider I/O.
- No automatic Cloud fallback exists. A BYOK failure remains a BYOK failure.
- Provider-native polling and cancellation are used where available. An ambiguous paid submission is never retried automatically.
- Google requests use `x-goog-api-key` and read the final audio part from the documented Interactions response. fal requests use `Authorization: Key ...` only for the documented queue host. Redirects are rejected and downloaded media is fetched without provider credentials.
- fal queue and media URLs are validated against the approved HTTPS hosts and paths. Media is streamed under a byte cap and checked for a valid signature before import.
- Output destinations are checked with existing project path rules before a paid request. A project switch retains the original target or rejects finalization.
- Unknown or expired `byok:` IDs return an independent-provider not-found result and never enter Cloud sign-in.

## Compatibility rationale

Keeping adapters and credentials behind a main-process gateway leaves the editor core, existing asset model, local execution, Cloud authentication, and current Cloud tool vocabulary stable. The normalized adapter contract lets additional providers implement the same lifecycle without putting provider-specific fields into project manifests or the Cloud API. The explicit selector makes routing auditable and prevents a paid provider failure from silently consuming Cloud credits.

## Branding and license

Use “Diffusion Studio” to identify upstream. Clearly identify separately distributed fork builds and review product names and logos before publishing. MPL-2.0 grants no general trademark rights. See the [repository license](../../LICENSE) and [brand references](../brand/README.md). Provider names and logos belong to their respective owners and must be shown only as attribution where needed. Do not imply endorsement by Google or fal.ai. New BYOK code and docs follow the repository MPL-2.0 license. Provider SDK code, copied schemas, trademarks, and media must retain their upstream notices and license terms. Prefer direct HTTP contracts already documented by each provider to avoid an unnecessary runtime SDK dependency.
