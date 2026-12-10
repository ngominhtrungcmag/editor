# BYOK from the CLI and MCP

Bring-your-own-key generation (Google `gemini-3.8-flash-tts`, fal `fal-ai/flux-2/klein/9b`) from the `diffusion` CLI and from agents through `diffusion mcp`.

## Requirements

- macOS only in this release. Elsewhere BYOK fails with "BYOK via the CLI and MCP is supported on macOS only in this release".
- The key is saved in Diffusion Studio under Settings, AI Providers, and agent access (CLI/MCP) is enabled for that provider. It is off by default. Without it, the app answers that the provider is not enabled.
- Keys are never passed to the CLI or MCP and the CLI does not read keys from the environment.

## Transport

BYOK uses only the app's private Unix socket (HTTP, user-private directory, mode 0700 directory and 0600 socket). Before every connection the CLI checks owner, modes, symlinks and the canonical path. Any failure is an error: there is no fallback to the TCP endpoint, which always refuses BYOK, and none to Cloud. If the socket is missing the CLI launches the app and waits for the socket (30 s).

## CLI (JSON output)

```sh
diffusion generate gemini-3.8-flash-tts --provider google -p "Hello from Diffusion Studio" '{"voice":"Kore"}'
diffusion generate fal-ai/flux-2/klein/9b --provider fal -p "a red fox in snow" '{"imageSize":"landscape_4_3"}' -o b-roll/fox.png
diffusion job byok:<uuid>
diffusion job byok:<uuid> --cancel
```

`generate` prints one JSON object: `id` (`byok:<uuid>`), `provider`, `model`, `status`, `cost` (always `"unavailable"`) and `assets`. Poll `job` with the id until the status is `succeeded`, `failed` or `canceled` (exit code 1 for the last two). `--output` takes a library path (needs an open project) or a disk path.

## MCP for agents

Register the stdio proxy:

```json
{ "mcpServers": { "diffusion": { "command": "diffusion", "args": ["mcp"] } } }
```

On macOS the proxy uses the private socket for the whole session (Cloud, local and BYOK tools) when the app has created it. A socket that fails validation stops the proxy with an error. If the socket does not exist, the proxy uses the legacy TCP endpoint and says so once on stderr; BYOK is then unavailable. Agents that register the HTTP URL directly cannot use BYOK. Agents call `generate` with `provider` and `job` with a `byok:` id.

## Errors and limits

- `estimate` and `maxCredits` are refused with `--provider`, before any file is resolved or any request is made. BYOK cost is not verified.
- An unknown or expired `byok:` id is not found; it never reaches Cloud. App restart expires active BYOK jobs.
- A paid submit is never retried automatically. Cancelling is a request to the provider, not proof the job stopped.
- Not supported: Linux and Windows, web, persistent jobs, budgets, other providers or models.
