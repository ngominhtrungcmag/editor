# BYOK from the CLI and MCP

Bring-your-own-key generation (Google speech and music, fal images, edits and video, Runway video, OpenAI images, edits and speech, ElevenLabs speech, music and sound effects, Apple on-device speech and upscaling) from the `diffusion` CLI and from agents through `diffusion mcp`.

## Requirements

- macOS or experimental Linux. Linux requires a private, canonical XDG_RUNTIME_DIR owned by the current user (0700) and secure credential storage. See [platform verification](PLATFORMS.md). Windows agent access is unavailable.
- The key is saved in Diffusion Studio under Settings, AI Providers, and agent access (CLI/MCP) is enabled for that provider. It is off by default. Without it, the app answers that the provider is not enabled.
- Keys are never passed to the CLI or MCP and the CLI does not read keys from the environment.

## Transport

BYOK uses only the app's private Unix socket (HTTP, user-private directory, mode 0700 directory and 0600 socket). Before every connection the CLI checks owner, modes, symlinks and the canonical path. Any failure is an error: there is no fallback to the TCP endpoint, which always refuses BYOK, and none to Cloud. If the socket is missing the CLI launches the app and waits for the socket (30 s).

## CLI (JSON output)

```sh
diffusion generate gemini-3.8-flash-tts --provider google -p "Hello from Diffusion Studio" '{"voice":"Kore"}'
diffusion generate fal-ai/flux-2/klein/9b --provider fal -p "a red fox in snow" '{"imageSize":"landscape_4_3"}' -o b-roll/fox.png
diffusion generate music_v1 --provider elevenlabs -p "calm piano" '{"duration":30}'
diffusion generate eleven_text_to_sound_v3 --provider elevenlabs -p "door slam" '{"duration":2}'
diffusion generate fal-ai/flux-2/klein/9b/edit --provider fal -p "make it night" '{"images":[{"path":"./photo.png"}]}'
diffusion generate fal-ai/veo3.1/fast --provider fal -p "Clouds move across a mountain" '{"duration":4}'
diffusion generate veo3.1 --provider runway -p "Animate this scene" '{"images":[{"path":"./start.png"}],"resolution":"1080p","duration":8}'
diffusion generate gpt-image-2.6-sunburst --provider openai -p "A botanical illustration"
diffusion generate gpt-realtime-2.1-mini --provider openai -p "Hello from Diffusion Studio"
diffusion generate lyria-3.5 --provider google -p "Instrumental piano with a slow build"
diffusion generate apple-upscale --provider apple '{"images":[{"path":"./small.png"}]}'
diffusion generate --provider elevenlabs -p "Hello"   # no model: the provider's default (its first catalog model)
diffusion job byok:<uuid>
diffusion job byok:<uuid> --cancel
```

`model` picks one of the provider's models; a model the provider does not offer is `invalid-input`. Image inputs are `{ "path": "…" }` entries in `images` (fal edit: 1 to 4, Apple upscale: 1). The app reads them only from the open project's folder (a relative path is relative to it), or, with no project open, from the absolute path you give; PNG, JPEG or WebP only, within the size caps. See [SECURITY.md](SECURITY.md). MCP clients must name `model` (it is required in the tool schema).

`generate` prints one JSON object: `id` (`byok:<uuid>`), `provider`, `model`, `status`, `cost` (always `"unavailable"`) and `assets`. Poll `job` with the id until the status is `succeeded`, `failed` or `canceled` (exit code 1 for the last two). `--output` takes a library path (needs an open project) or a disk path.

## MCP for agents

Register the stdio proxy:

```json
{ "mcpServers": { "diffusion": { "command": "diffusion", "args": ["mcp"] } } }
```

On macOS and Linux the proxy uses the private socket for the whole session (Cloud, local and BYOK tools) when the app has created it. A socket that fails validation stops the proxy with an error. If the socket does not exist, the proxy uses the legacy TCP endpoint and says so once on stderr; BYOK is then unavailable. Agents that register the HTTP URL directly cannot use BYOK. Agents call `generate` with `provider` and `job` with a `byok:` id.

## Errors and limits

- `estimate` and `maxCredits` are refused with `--provider`, before any file is resolved or any request is made. BYOK cost is not verified.
- An unknown or expired `byok:` id is not found; it never reaches Cloud. App restart expires active BYOK jobs.
- A paid submit is never retried automatically. Cancelling is a request to the provider, not proof the job stopped.
- Not supported: Linux and Windows, web, persistent jobs, budgets, other providers or models.

## Local diagnostics

In BYOK mode, run `diffusion report --byok` alone to read agent events through the private socket. This command creates no GitHub issue. The ordinary `diffusion report <title>` publishes an issue. For editor events use **Settings → AI Providers → Copy diagnostics**.

The app holds the last 100 operations in memory across both caller types and filters by caller type before returning them. Each JSON line includes provider, model when known, operation, status, latency in milliseconds and HTTP status when supplied by an adapter error. Credential values, prompts, project paths and provider response bodies are excluded.
