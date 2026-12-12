# BYOK security model

## Status

These are implementation requirements for Milestone 1. They are not claims that the controls are already deployed.

## Trust boundaries

1. **Renderer and web code** are untrusted for credential handling. They may request a provider operation through typed DAPI/IPC, but never receive a saved key.
2. **Electron main** is the credential and provider gateway. It validates IPC payloads at runtime, decrypts with `safeStorage` only for the outbound request, and returns masked credential summaries and redacted job metadata.
3. **Provider adapters** accept normalized input and an in-memory credential. They return normalized lifecycle results and bytes, never credentials or unvalidated URLs.
4. **Legacy loopback HTTP/MCP** remains a Cloud/local surface. Existing Host checks do not constitute BYOK authorization. BYOK is rejected there.
5. **Private Unix socket** is the local BYOK surface. Main creates it in a user-private OS temporary directory, derived via a shared helper from the macOS per-user temporary directory, with directory mode `0700` and socket mode `0600`, verifies owner/path type, and removes its own socket on shutdown. The CLI/MCP stdio proxy repeats these checks before every connection. Validate socket path length and confirm the previous listener is gone and the stale path is an owned socket before unlinking it. Same-user processes can access the socket, so per-provider opt-in authorizes local paid execution and should default to off. Agents using URL registrations need manual stdio registration for BYOK. Other platforms require equivalent user-specific ACL support and may remain unsupported in this milestone.
6. **Providers and downloaded media** are external. Fixed official hosts, expected paths, HTTPS, redirect rejection, byte limits, timeouts, and media signatures are required.

## Secret handling rules

- Never place raw keys in source, project files, manifests, localStorage, logs, telemetry, MCP results, error text, screenshots, or renderer replies.
- Store credentials only in the main-process vault. Use a versioned, atomic vault format and fail closed when the platform cannot provide secure storage. Linux `safeStorage` `basic_text` must be rejected for saved provider keys.
- Validate trusted top-frame IPC sender and payload shape before any vault operation. Return controlled errors that do not echo input.
- Keep provider credentials isolated by provider ID. A Google read cannot return fal.ai material and vice versa.
- Clear the password field after the dedicated save call. Do not add a generic “get secret” IPC method.
- Do not forward `Authorization` or `x-goog-api-key` across redirects. Download result media without provider credentials.

## Future standalone web backend

Standalone web BYOK is deferred until an authenticated backend can enforce user-scoped credential and job access. The server would own credential storage, decryption, and provider requests. Browser builds and runtime config carry no keys. Desktop vault contents stay local and are never copied into the server vault.

## Routing and job safety

Provider selection is explicit. CLI/MCP requests require both the private socket and opt-in for the selected provider. `estimate` and `maxCredits` fail before asset resolution, filesystem access, upload, or network activity. BYOK requests never call Cloud tRPC and never retry through Cloud.

Main owns `byok:<uuid>` job state, including adapter ID, upstream job ID, original destination, project identity, and session. A renderer reload does not change that binding. App restart expires active jobs. Unknown, expired, or mismatched jobs fail independently and never trigger Cloud authentication.

fal cancellation is best effort. A `200` means immediate cancellation and `202` means cancellation requested. A completed request returning `400` is not treated as a new submission. No ambiguous paid request is resubmitted.

## Input images

BYOK models can take input images (fal FLUX.2 Klein edit, Apple upscale). Images never go to a third-party host: fal receives them as data URIs in the documented queue request, and Apple reads them on this Mac.

- **Editor (IPC)**: the renderer sends `{ bytes, mediaType, src? }` per image over `BYOK_GENERATE`. The IPC checks the shape (plain objects, known keys, at most 8); the adapter checks the count, the per-image and total byte caps, and that the bytes' signature is PNG, JPEG or WebP and matches the claimed type. `src` is only a library path kept for rerun and reuse.
- **CLI/MCP (private socket)**: the caller sends file paths, never bytes. Main reads them (`apps/desktop/src/dapi/byok-images.ts`) after the job's target is settled and before the paid request. With a project open, a file must resolve (symlinks and `..` followed) inside that project's folder, a relative path being relative to it; an outside path is refused. With no project open only an absolute path is accepted: it is the caller's explicit choice, so per-provider agent opt-in is the only barrier there. Only regular files within the model's byte cap whose bytes are PNG, JPEG or WebP are read; the type comes from the bytes, not the name or extension.
- Limits fail before any request: fal edit 1 to 4 images, 10 MiB each and 20 MiB in total (our caps; fal documents no request limit); Apple upscale one image up to 50 MiB.
- The request a job records for rerun and reuse (`input` on the job view and the import) holds the model id and its fields, never a key and never image bytes. Its `images` are library paths, present only when every image came from the library (an editor image carrying `src`); images read from a socket path are omitted.

## Validation and regression requirements

Mock tests must cover missing credentials, malformed IPC, untrusted sender, cross-provider isolation, opt-in off, invalid socket ownership/mode/path, an unexpected TCP listener, malformed provider URLs, redirects, empty or invalid media, timeouts, rate limits, cancellation, renderer reload, project switching, expired IDs, and zero Cloud calls in BYOK mode. Existing Cloud/local tests must remain green.

Live provider calls are blocked until credentials and explicit user approval exist. Any live smoke test must record the provider, model, date, and approval without recording a key or generated secret.
