# Agent chat — reasoning effort per model

Goal: the agent chat picker lets the user choose the reasoning effort of each agent's model (Claude Code, Codex, Antigravity), showing only the levels that model supports.

## Today

- Harnesses: `claude` (Claude Agent SDK) and `codex` (Codex app-server). No Antigravity.
- The picker is harness → model. `ModelRef` is `{ harness, model }`; no effort anywhere in the protocol, host, store or UI. Every turn runs at the CLI's default effort.

## What each agent supports (checked on this machine, 2026-12-10)

| Agent | Per-model list | Levels | How to set |
| --- | --- | --- | --- |
| Claude Code (Agent SDK) | `ModelInfo.supportsEffort`, `supportedEffortLevels` from `initializationResult().models` | low, medium, high, xhigh, max (model-dependent; `max` session-scoped) | `Options.effort` when the session opens; `query.applyFlagSettings({ effortLevel })` to change it mid-session |
| Codex (app-server, codex-cli 0.175) | `model/list` → `supportedReasoningEfforts[{ reasoningEffort, description }]`, `defaultReasoningEffort` | whatever the model advertises (none, minimal, low, medium, high, xhigh seen in the schema) | `turn/start` `effort` (applies to this and later turns) |
| Antigravity (`antigravity`/`agy` CLI) | not per model in `--help`; needs a spike on `antigravity acp` | none, low, medium, high, xhigh, max | `--effort`, `--model`; `acp` stdio server or `--print` with stream-json |

## Plan

| # | Item | Where | Size |
| --- | --- | --- | --- |
| 1 | **Protocol.** `HarnessInfo.models[]` gains `efforts?: string[]` and `defaultEffort?: string`; `ModelRef` and `ChatSummary` gain `effort?: string`. Missing effort = the model's default, so old chats and clients keep working. | `packages/agent-chat/src/protocol.ts` | S |
| 2 | **Claude.** Keep `supportedEffortLevels` in `claudeModels` (only when `supportsEffort`); pass `effort` in `open()`; on a change mid-session call `applyFlagSettings({ effortLevel })` the way `setModel` is called today. | `host/claude.ts` | S |
| 3 | **Codex.** Map `supportedReasoningEfforts` / `defaultReasoningEffort` in the `model/list` probe; send `effort` in `turn/start`. The static fallback models get no efforts (picker hides the menu). | `host/codex.ts` | S |
| 4 | **Host checks.** An effort not in the chosen model's list is refused (not silently changed); the chat records the effort used; a resumed chat reopens with it. | `host/host.ts`, `host/store.ts` | S |
| 5 | **Picker.** An "Effort" menu next to the model picker in the composer, listing only the selected model's levels, default marked; trigger reads e.g. "Opus 5.5 · High". Last choice remembered per harness + model. Hidden when the model has no levels. Keyboard and screen-reader labels like the model picker. | `apps/web/src/agent-chat/model-picker.tsx`, `composer.tsx`, `store.ts` | M |
| 6 | **Antigravity harness.** New `host/antigravity.ts` over `antigravity acp`: probe (installed, version, signed in), models and efforts, turns with `--model`/`--effort` or the ACP equivalent, events mapped to items, questions, the Diffusion MCP server, interrupt, resume. Starts with a spike to confirm what ACP exposes per model. | `packages/agent-chat/src/host`, `harness-icon` | L |
| 7 | **Tests.** Model/effort mapping for Claude and Codex probes; effort in Claude options / `applyFlagSettings` and Codex `turn/start`; host refusal of an unsupported level; picker shows only supported levels; fake harness with efforts for UI tests; Antigravity against a fake ACP peer. | `*.test.ts` | M |
| 8 | **Hand check** in the dev app with an isolated profile. Sending a real turn spends the user's Claude/Codex/Antigravity quota, so only with permission. | — | S |

Sizes: S under a day, M 1–3 days, L 3+ days. Items 1–5 and 7 (Claude + Codex) are about 3–4 days; Antigravity (6) adds about a week including the spike.

## Open decisions

1. **Picker shape.** Recommended: a separate Effort menu beside the model. Alternative: a third level under each model (more clicks, harder to see the current level).
2. **Default.** Recommended: the model's own default until the user picks, then remember per model.
3. **Antigravity now or later.** Recommended: ship Claude + Codex first, Antigravity as the next step after the ACP spike.
