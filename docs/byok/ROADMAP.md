# BYOK roadmap

Milestone names describe planned work. Completion requires the stated tests and security review.

## Milestone 1 — foundation

- Add `packages/ai-providers` with registry, capabilities, normalized jobs, credential interfaces, and Google Gemini TTS plus fal.ai FLUX 2 Klein adapters.
- Add main-process `safeStorage` vault, masked summaries, trusted IPC, provider isolation, and fail-closed platform checks.
- Route explicit BYOK requests through DAPI without Cloud fallback. Preserve local and Cloud paths and the existing Cloud `generate` contract.
- Expose provider and model metadata, masked credential summaries, and machine-readable job status through the applicable desktop and CLI/MCP entry points.
- Add provider-native polling/cancellation, validated output import through the existing asset library, and mocked lifecycle tests.
- Add an OS-user-private Unix socket for CLI/MCP BYOK with a stdio proxy. Keep the existing loopback TCP surface Cloud/local only.
- Document baseline checks and leave live API smoke tests blocked without approval.

## Milestone 2 — product integration

- Refine provider-aware settings and Generate status beyond the foundation slice. Improve accessible error states and project/session binding visibility.

## Decision (2026-12-10): one AI source per app

- Diffusion Studio Cloud (subscription, credits) and BYOK are an app-wide mode chosen in Settings, not a per-generation picker. Nothing mixes them: in BYOK mode no credits, upgrade prompts or Cloud calls; in Cloud mode no BYOK UI. CLI/MCP follow the same mode.
- Features BYOK does not cover are handed off to an external tool (CLI/MCP agent) and its results imported into the asset library.
- Work items, efforts and open decisions: [MODE-PLAN.md](MODE-PLAN.md).

## Milestone 3 — operational hardening

- Add bounded retry policy only for safe pre-submission validation and transport failures with clear submission state.
- Add metrics that contain provider/model/status and latency, never keys, prompts containing secrets, or authorization headers.
- Add platform-specific ACL support for local sockets and explicit unsupported-platform messaging.
- Evaluate documented provider rate limits, output caps, and user-facing cost availability.

## Milestone 4 — durable execution

- Design persisted job recovery and result retention with project identity binding.
- Add restart recovery only after threat modeling, migration tests, and a reviewed retention policy.
- Consider additional providers or streaming only after the normalized contract and security gates remain stable.

## Next phase — AI agent catalog

- Add an Agents page in desktop Settings with Installed and Available to install sections, a Refresh action, and a per-agent enable toggle. Show the agent's supported Chat and CLI modes and provide installation guidance for missing agents.
- Keep Claude Code, Codex, Antigravity, and Local model in the existing agent chat. Verify OpenCode 2 and Pi first as expansion candidates, then evaluate GitHub Copilot and Grok. Treat Orca's agent settings as a UI reference.
- Enable in-app Chat for agents with a documented interface that supports streaming and cancellation. Use the existing external-tool handoff for CLI-only agents. Use each agent's own configuration and its normal permission flow.
- Acceptance: Refresh updates installation status, enabled Chat agents are selectable in the composer, and CLI-only agents can receive a project task through handoff. Verify that missing or disabled agents cannot start a session and that existing chats still open.

## Deferred without a new approval

Standalone browser BYOK, broad provider catalogs, automatic Cloud fallback, raw-key export, generic secret IPC, provider SDK sprawl, and live paid tests without credentials and explicit permission are outside this roadmap’s current acceptance scope.
