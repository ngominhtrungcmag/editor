# AI source mode — plan

Decision (2026-12-10, see [ROADMAP.md](ROADMAP.md)): one app-wide AI source, **Cloud** (subscription, credits) or **BYOK** (own keys). They never mix. In BYOK mode, features BYOK does not cover are handed off to an external tool and its results imported.

Size (work, not model effort): S ≈ under a day, M ≈ 1–3 days, L ≈ 3+ days. Each item ends with its tests and a hand check in the running app.

## Work items

| # | Item | Where | Size |
| --- | --- | --- | --- |
| A | **Mode in main.** `aiSource: "cloud" \| "byok"` saved in userData (not the vault), default `cloud`; trusted-sender IPC get/set; change event to the renderer. | `apps/desktop/src` (new `ai-source.ts`), `main-channels.ts` | S |
| B | **Enforcement, not just hiding.** DAPI: in BYOK mode refuse every Cloud tool (`generate` without `provider`, Cloud `job`, `transcribe`, `listen`) on TCP and socket; in Cloud mode refuse BYOK on the socket. Renderer: a tRPC link refuses `generate`, `jobs`, `uploads`, `estimate`, `models` before any network use in BYOK mode. Errors name the mode and how to switch. | `apps/desktop/src/dapi/server.ts`, `apps/web/src/lib/api.ts` | M |
| C | **Switching rules.** No switch while a job (Cloud or BYOK) is running; say which one. Switching to BYOK with no enabled key is allowed but points to AI Providers. | main + Settings | S |
| D | **Settings.** One "AI source" choice; AI Providers shown only in BYOK; in BYOK the AI credits page and credit badges are hidden (Billing stays for the account). | `dashboard/settings-view.tsx`, `pages/dashboard.tsx` | S–M |
| E | **Generator.** Remove the per-run provider picker. Cloud: unchanged. BYOK: only the modes a saved provider covers (Image → fal, Voice → Google), no references, no credits, cost "Billed by your provider". Other modes show the handoff (G). | `genai/prompt-input.tsx`, `prompt-input-actions.tsx` | M |
| F | **Cloud-only entry points.** One `useAiSource()` helper and one handoff component, used by: upscale, remove background, auto captions, make video, edit with prompt, rerun / reuse settings, node menu and asset info credit tags, upgrade dialog (no "out of credits" in BYOK). | `components/commands/*`, `canvas/action-bar.tsx`, `upgrade-dialog.tsx`, `engine/generate/captions.tsx` | L |
| G | **External tool handoff.** Button "Do this with an external tool": opens the in-app agent chat (Claude Code / Codex harness already supported) with a prefilled task, or copies the task for any MCP client. The agent writes its result into the project folder and the editor imports it. Verify the folder-watch import path; add an explicit import tool only if it falls short. | `agent-chat`, `projects.ts`, DAPI catalog | M–L |
| H | **CLI / MCP follow the mode.** The served catalog hides Cloud tools in BYOK and BYOK params in Cloud; `diffusion` reports the mode; `generate` without `--provider` in BYOK mode fails with a clear message (no silent default). | `dapi/server.ts` `serveCatalog`, `apps/cli/src` | M |
| I | **Existing data.** Existing users stay on Cloud; saved keys do not switch the mode. A Cloud generation record rerun in BYOK mode goes to the handoff. | `use-generation-records.ts`, `rerun.tsx` | S |
| J | **Tests.** Mode store + IPC sender checks; refusal matrix (mode × transport × tool); tRPC guard; UI gating per entry point; extend `e2e.test.ts`; hand pass in the dev app (isolated profile). | all of the above | M |
| K | **Docs.** ARCHITECTURE, SECURITY (mode is a billing boundary enforced in main), CLI-MCP, STATUS. | `docs/byok` | S |

Total: about 3–4 weeks of work for one person, mostly F, G and B.

## Open decisions

1. **Which external tool.** Recommended: the in-app agent chat (Claude Code / Codex) plus "copy task" for any other MCP client. Alternative: a specific outside app the user names.
2. **Sign-in in BYOK mode.** Recommended for now: keep the Diffusion Studio sign-in; only Cloud AI calls are blocked (account, billing and analytics stay). A no-account offline BYOK mode is L and deferred.
3. **Transcribe / listen in BYOK.** Recommended: handoff now; a BYOK transcription provider later (needs its own catalog entry and tests).
4. **Windows / Linux.** The editor BYOK path works where the vault has secure storage; agent access to BYOK stays macOS-only (Milestone 3 socket ACLs). The handoff itself does not need BYOK, so it works everywhere.

## Order

1. A, B, C (enforcement first, so nothing can mix even before the UI changes).
2. D, E, I.
3. H, then G and F.
4. J throughout, K last; then the hand pass and the live smoke test (it now goes through the BYOK-mode generator), then Milestone 3.
