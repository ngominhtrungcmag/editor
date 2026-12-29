# Film harness research

Checked GitHub repository pages and API metadata on 2026-12-29. Activity is the latest `pushed_at` returned by GitHub; license is the repository metadata. Integration cost is relative to this repository's existing TypeScript/Electron harness. A repository page or API response that was unavailable would be marked **not verified**.

| Repository | Exists / license / latest activity | Mechanism that matters | Limits / cost to integrate | Verdict |
| --- | --- | --- | --- | --- |
| [pi-mono](https://github.com/badlogic/pi-mono) | exists; MIT; 2026-12-28 | extensible coding-agent harness with sessions, tools and skills | text/tool oriented; visual review adapter still needed; low | adapt |
| [opencode](https://github.com/anomalyco/opencode) | exists; MIT; 2026-12-29 | agent runtime, provider routing and tool execution | broad runtime assumptions; medium | adapt |
| [codex](https://github.com/openai/codex) | exists; Apache-2.0; 2026-12-28 | local coding-agent loop and sandbox/tool model | coding-task focus; medium | adapt |
| [OpenHands](https://github.com/OpenHands/OpenHands) | exists; MIT; 2026-12-29 | agent orchestration and workspace execution | service-heavy and larger surface; high | reuse ideas |
| [langgraph](https://github.com/langchain-ai/langgraph) | exists; MIT; 2026-12-29 | durable graph/state orchestration | Python/graph runtime does not fit existing no-new-framework decision; high | own |
| [mcp-for-blender](https://github.com/ahujasid/mcp-for-blender) | exists; GPL-3.0; 2026-12-29 | MCP bridge that drives Blender through scripts | GPL boundary and Blender-specific transport; high | avoid |
| [mcp-blender](https://github.com/PWereh/mcp-blender) | exists; AGPL-3.0; 2026-09-15 | MCP Blender scene automation | AGPL and external Blender dependency; high | avoid |
| [claude-blender](https://github.com/minihellboy/claude-blender) | exists; MIT; 2026-10-17 | Claude-to-Blender workflow | narrow to Blender and model-specific; medium | reuse ideas |
| [design-diff](https://github.com/planetabhi/design-diff) | exists; MIT; 2026-11-15 | image comparison / visual diff workflow | useful for pixels, lacks shot contracts; low-medium | adapt |
| [agent-vision](https://github.com/rvanbaalen/agent-vision) | exists; no declared SPDX license; 2026-04-25 | vision input for agents | license needs confirmation; low-medium | investigate |
| [VBench](https://github.com/Vchitect/VBench) | exists; Apache-2.0; 2026-08-21 | dimension-based video quality benchmark | model/data and generation-oriented; high | reuse ideas |
| [Video-Bench](https://github.com/Video-Bench/Video-Bench) | exists; Apache-2.0; 2025-06-09 | human-preference video evaluation | benchmark corpus/model workflow; high | reuse ideas |
| [PerceptualSimilarity](https://github.com/richzhang/PerceptualSimilarity) | exists; BSD-2-Clause; 2024-07-02 | LPIPS perceptual image distance | Python/model dependency; medium | adapt later |
| [dinov2](https://github.com/facebookresearch/dinov2) | exists; Apache-2.0; 2026-12-15 | self-supervised visual embeddings | heavyweight model/runtime; high | adapt later |
| [Open3D](https://github.com/isl-org/Open3D) | exists; license metadata NOASSERTION; 2026-12-20 | geometry, 3D measurement and visualization | native/Python footprint; high | own minimal measurements |
| [diffusionstudio/editor](https://github.com/diffusionstudio/editor) | exists; MPL-2.0; 2026-12-21 | this editor's JSX, renderer and capture model | source of truth; local | reuse |
| [manim](https://github.com/ManimCommunity/manim) | exists; MIT; 2026-12-29 | declarative mathematical animation | Python renderer and separate scene model; high | reuse ideas |
| [motion-canvas](https://github.com/motion-canvas/motion-canvas) | exists; MIT; 2026-07-02 | TypeScript timeline and 2D animation authoring | overlaps authoring but not app measurement; medium | reuse ideas |
| [three.js](https://github.com/mrdoob/three.js) | exists; MIT; 2026-12-29 | WebGL scene graph and camera math | already used by project surfaces; low | reuse |
| [Blender](https://github.com/blender/blender) | exists; license metadata NOASSERTION; 2026-12-29 | full 3D renderer and scene tooling | external app, large integration and licensing review; very high | optional bridge |

The strongest direct reuse is the existing editor renderer, Three.js, and small pieces of design-diff style comparison. Agent runtimes can supply an adapter, while the harness should retain its own contracts, measurements, persistence and verdict policy. Blender MCP repositories are excluded by GPL/AGPL boundaries and their external-process assumptions. Learned perceptual metrics remain a later optional evaluator because deterministic offline fixtures and app-rendered evidence are the current gate.
