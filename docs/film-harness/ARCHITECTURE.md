# Film production harness

Correct rendered output is the deliverable. The harness makes a wrong picture detectable and keeps it from being approved through the app's normal interfaces.

The Film harness switch is on by default and is saved in `userData/production/settings.json`. Each production and shot tool call checks it. Turning it off deletes nothing.

## What existed, and the gap

| Need | Already here | Gap |
| --- | --- | --- |
| Tools, sessions | `@orbital/dapi` catalog, served by `DapiServer` over MCP and by the CLI | none: add tools to the catalog |
| Rendering | `capture` compiles the project from disk and draws offscreen with the export's encoder | the pictures carry no provenance |
| Structure | `check` | cannot see a wrong picture |
| Production loop | `apps/cli/src/production-loop.ts`, `@orbital/agent-runtime` | the caller reports its own success, and nothing persists |
| Model access | `packages/agent-chat` harness adapters (Claude, Codex, Antigravity, OpenCode, Pi, local) | no picture input, no structured one-shot review |
| Persistence | `NoteStore`: SQLite in `userData`, main process only | nothing for productions |

## Decisions

1. **Main owns the verdict.** State, gates, evidence and approvals live in SQLite and files under `userData/production`, written only by the main process. No tool accepts a status, a gate result, an image or an evidence id as proof. The author asks for a render or a review; main runs it and records what came back.
2. **Main takes its own pictures.** It hashes the project (source and assets), asks the renderer for frames through an internal call, hashes again, and discards the job if the two differ. Artifacts are stored under their sha256 and rehashed when read.
3. **The author never reviews.** Main starts the reviewer in a new session with contracts, pictures and measurements only. An author's own opinion is not accepted. No reviewer, no vision or a malformed answer means NEEDS_HUMAN_REVIEW, never PASS.
4. **Measured before judged.** Position, size, visibility, order, motion and facing come from the scene graph on every frame of the shot. A failed measurement fails the gate whatever the reviewer says.
5. **People approve in a native dialog shown by main.** Project code runs in the renderer, so a renderer message alone is not proof of a person.
6. **Any source change makes approvals stale.** The revision covers the project folder, the asset library it uses and every file the app's compile reads. Main re-renders the approved frames: identical pictures, measurements and hashes of every frame of the shot carry the approval to the new revision, anything else needs review again. This is the regression check.
7. **No new package, framework or server.** Contracts are in `packages/dapi/src/production.ts`, the engine in `apps/desktop/src/production/`, renderer measurement in `apps/web/src/dapi`, the reviewer in `packages/agent-chat`.

Three.js lives inside project code, out of the engine's sight, so a 3D scene opts in to measurement by registering its scene and camera. A 3D subject that is not registered is `found: false`, which blocks its checks.

## Threat model

In scope: an author, or project content, that uses the MCP tools, CLI and project files. Out of scope: a process running as the same user with an unrestricted shell. It can edit `userData`, patch the app or drive the UI. Rehashing catches casual tampering, not a determined one.

Known limit: a project script made to cheat. Project code runs in the same renderer of the editor that draws, measures, hashes and compares the pictures, so a malicious one can answer main with invented pictures and numbers. Main cannot detect this. Closing it needs capture in a separate process that runs no project code of its own choosing outside the scene it draws, and that returns pixels main measures itself.

OpenCode and Antigravity ACP sessions cannot reliably disable their built-in tools and persistence, so they are never used as isolated visual reviewers. If either is the only harness or is explicitly selected, the reviewer reports that it cannot be isolated rather than running it.

Project code draws the picture and therefore can lie to measurements (for example with a misleading 3D registration). The reviewer sees the real pixels, which is why measurements can fail a gate but cannot pass a visual requirement alone.
