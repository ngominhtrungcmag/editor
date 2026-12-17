<p align="center">
  <img src="apps/desktop/assets/icon.png" alt="Orbital Studio" width="96" />
</p>

<h1 align="center">Orbital Studio</h1>

<p align="center">A code-first video editor. An independent fork of <a href="https://github.com/diffusionstudio/editor">Diffusion Studio</a>.</p>

Edit videos with Codex, Claude Code, OpenCode 2, or Pi. Refine any output in a fully featured editing environment.

Every edit you make is written to real code, so the agent always sees the latest version. A headless mode is available too.

## What people do with it

Drop your raw footage and files into a folder, then ask for the video you want. That's it.

The agent handles everything from there:

- Cuts the clips
- Removes filler words
- Adds subtitles
- Applies color correction and filters
- Handles animations
- Renders the final video

Beyond finishing a cut, it covers:

- **Motion graphics**: explainers, promos, and title sequences
- **Clipping**: highlights from a long video, reformatted for social
- **Video understanding**: summaries, scene search, quotes with timestamps

## Getting started

To run Orbital Studio from this repository, follow the [local setup instructions](#contributing--local-setup).

Use the Electron fallback with Claude Code, Codex, Cursor, Copilot, or Gemini CLI. Electron registers its MCP server with your agent so you can ask for what you want in plain language.

## Prompt examples

<details open>
<summary><b>Motion graphics</b></summary>

```text
Create a polished, 20-second SaaS product promo video for https://typesafe.ai/. Use the website’s branding and highlight the product’s main benefit with animated UI mockups, concise on-screen text, and smooth transitions. End with a clear call to action.
```

```text
Recreate the 3blue1brown animation from https://youtu.be/HEfHFsfGXjs, closely matching its visual style, pacing, framing, colors, labels, and transitions. Use the exact collision mathematics from Gregory Galperin's original paper, do not approximate the physics.
```

</details>

<details>
<summary><b>Video editing</b></summary>

```text
Edit the footage in /path/to/folder
```

```text
Turn this footage into a polished YouTube video. Add readable captions and an attention-grabbing graphic in the opening to give viewers a strong visual hook.
```

</details>

<details>
<summary><b>Clipping</b></summary>

```text
Can you pull the best 30-second moment from https://youtu.be/MtQ0qxyf-Ds and make a vertical version for social?
```

```text
Make a 15-second version of this launch video. https://x.com/claudeai/status/2045156267690213649
```

</details>

<details>
<summary><b>Video understanding and reasoning</b></summary>

```text
In three bullets, explain what starts the conflict. Include timestamps. https://youtu.be/aqz-KE-bpKQ
```

```text
Name three recurring locations and give one visual cue that distinguishes each. https://youtu.be/dQw4w9WgXcQ
```

</details>

## Made with Diffusion Studio

Both were created by prompting. The compositions are published in [diffusionstudio/open-projects](https://github.com/diffusionstudio/open-projects):

| [Launch video](https://github.com/diffusionstudio/open-projects/tree/main/launch-video) | [Raise announcement](https://github.com/diffusionstudio/open-projects/tree/main/raise-announcement) |
| --- | --- |
| <img src="assets/launch-video.gif" alt="Launch video" width="420" /> | <img src="assets/raise-announcement.gif" alt="Raise announcement" width="420" /> |

## How it works

Orbital Studio uses [SolidJS](https://www.solidjs.com) modules as the document source. Think IDE, but it renders a video canvas instead of text.

Editing works both ways: change something on the canvas and the code updates; change the code and the canvas redraws.

The Electron app includes command-line tools that let agents watch and listen to footage, edit it on a timeline, and render the result.

## Compositions as code

A project is a folder of that JSX: `open` a folder once (`diffusion open <dir>` from a shell), then edit the files. Saving recompiles the entry file and mounts it directly into the editor's ECS.

Every element carries an `id`, which is how the write-back finds its target: a rect dragged on the canvas, a clip trimmed on the timeline, or a retyped line lands as a prop on the element that authored it.

The root is a `<stage>` holding one `<scene>` per frame you cut in:

```tsx
import { For } from "solid-js";

const TITLES = [
  { text: "The Grid", start: 0, end: 2.5 },
  { text: "Neon Nights", start: 2.5, end: 5 },
];

export default function Project() {
  return (
    <stage camera={[0.3, 0, 0, 0.3, 85, 150]}>
      <scene name="Intro" width={1920} height={1080} fill="black" active>
        <video src="footage/city.mp4" start={0} end={5} width={1920} height={1080} />
        <For each={TITLES}>
          {(t) => (
            <text
              width={1920}
              height={1080}
              textAlign="center"
              textBaseline="middle"
              fontSize={128}
              color="#FFFFFF"
              start={t.start}
              end={t.end}
            >
              {t.text}
            </text>
          )}
        </For>
      </scene>
    </stage>
  );
}
```

Everything a mount produces stays a first-class editor node, so a person can pick up in the UI exactly where the script left off.

## Seeing and hearing the media

Cutting footage requires understanding it. The app exposes the inspection tools an agent needs to work with media it cannot watch — as MCP tools, and as the same commands in a shell:

```sh
diffusion probe clip.mp4                                # container + codec metadata, like ffprobe
diffusion grab clip.mp4 -t 0 12 45                      # decode frames to PNGs
diffusion filmstrip clip.mp4                            # grid of video frames
diffusion waveform track.mp3                            # audio waveform, silence flagged
diffusion transcribe interview.wav                      # timed, word-level transcript
diffusion listen interview.mp4 -p "what is said in the intro?"   # ask a multimodal model
diffusion capture intro -t 0 2 4                        # the frames a render would produce, by scene id
```

Each command is the MCP tool of the same name: `diffusion grab` is `grab`, `--per-sheet` is `perSheet`.

| Command | Purpose |
| --- | --- |
| `diffusion open` | Launch the app and open (or create) a project folder, anywhere on disk |
| `diffusion context` | Summary of app state |
| `diffusion capture` | Render frames of a scene, as an export would, to a labelled contact sheet or one PNG per position |
| `diffusion check` | Check a node's subtree for structural mistakes (black-frame gaps, never-visible nodes, failed sources) and report subtree stats |
| `diffusion probe` / `grab` / `filmstrip` / `waveform` / `transcribe` / `listen` | Inspect a file by id or path |
| `diffusion fonts` | Discover Google Fonts and local font families |
| `diffusion screenshot` / `diffusion logs` | The app itself: capture the window, read recent console output |
| `diffusion report` | Report a bug in the tools or the app: diagnostics bundled, filed as a GitHub issue via `gh` |

Conventions throughout: every result is one JSON object, the same structured content the MCP tool returns; errors go to stderr with exit code `1`. Everything is built to be piped, grepped, and driven by a program.

## Documentation

- [Tool reference](docs/reference/tools/README.md): every tool and CLI command, its options, and its output
- [JSX reference](docs/reference/jsx/README.md): the composition markup with elements, timing, paints, and captions
- [Examples](docs/examples/README.md): runnable compositions, from basic scenes to three.js and raw WebGPU

## Repository layout

| Path | Package | What it is |
| --- | --- | --- |
| `apps/web` | `@diffusionstudio/web` | The editor UI (Solid + Vite) |
| `apps/desktop-tauri2` | Rust crate | Default Tauri 2 desktop shell with WKWebView on macOS |
| `apps/desktop-tauri` | Rust crate | Tauri 3 desktop fallback with Chromium Embedded Framework (CEF) |
| `apps/desktop` | `@diffusionstudio/desktop` | Electron desktop fallback |
| `apps/cli` | `@diffusionstudio/cli` | The `diffusion` CLI (`dapi` alias): a client of the app's MCP server |
| `packages/runtime` | `@diffusionstudio/runtime` | Headless editor runtime: the koota world, traits, actions, systems, media decoding, capture. No DOM, no Solid |
| `packages/reconciler` | `@diffusionstudio/reconciler` | Evaluates a compiled project bundle and reconciles its element tree onto runtime entities, via Solid's universal renderer |
| `packages/jsx` | `@diffusionstudio/jsx` | The authoring API: element vocabulary and types |
| `packages/assets` | `@diffusionstudio/assets` | A project's asset library: the `assets.yml` manifest, content hashing, probing, resolution |
| `packages/encoder` | `@diffusionstudio/encoder` | Offline video/audio/image encoding over runtime worlds (mediabunny) |
| `packages/koota-solid` | `@diffusionstudio/koota-solid` | Solid bindings for koota, ported from `@koota/react` |

## Contributing / local setup

Orbital's Tauri desktop setup targets macOS. Linux is unverified, and Windows and other platforms are currently unsupported by the Orbital Tauri host.

Install Node 20+, npm, Bun, Rust and Cargo, and the Xcode Command Line Tools. The default desktop launcher requires the Tauri 2 Cargo CLI on PATH. Bun builds the bundled sidecars. [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
git clone https://github.com/ngominhtrungcmag/editor.git
cd editor
npm install
cargo install tauri-cli --version 2.13.0 --locked
cargo tauri --version

npm run dev
```

The Tauri launchers build and embed the Vite assets on each run. Rerun the command after changing the web source.

| Command | Action |
| --- | --- |
| `npm run dev` or `npm run dev:desktop` | Launch Tauri 2 with packaged web assets |
| `npm run build:desktop` | Build the Tauri 2 application binary |
| `npm run make` | Build and ad hoc sign the Tauri 2 macOS `.app` bundle |
| `npm run dev:desktop:tauri2`, `npm run build:desktop:tauri2`, `npm run make:tauri2` | Use the explicit Tauri 2 aliases |
| `npm run dev:desktop:tauri3`, `npm run build:desktop:tauri3`, `npm run make:tauri3` | Launch, build, or package the Tauri 3 CEF fallback |
| `npm run dev:desktop:electron` | Launch the Electron fallback |
| `npm run build:desktop:electron` or `npm run make:electron` | Build or package Electron |
| `npm run dev:web_v1` | Run the browser development app |
| `npm run build` | Build the browser app |

The Tauri 3 fallback uses the npm-installed Tauri 3 CLI and requires CMake and Ninja. Its first native build downloads Chromium. [Tauri 3 CEF prerequisites](https://v3.tauri.app/develop/cef/#prerequisites)

Tauri guest mode lists, creates, and opens local projects and lets you edit them without signing in or configuring `apps/web/.env`. Account, billing, and cloud services require a signed-in session. For browser or Electron development, copy `apps/web/.env.example` to `apps/web/.env` and configure sign-in.

Tauri opens one project per process. To reopen a project after restarting, select it in the native folder picker and approve loading its code. Save As requires a new destination. Use the Electron fallback for OAuth, magic links, custom Babel plugins, agent chat, and the MCP server and CLI integrations.

To put `diffusion` (and its `dapi` alias) on your PATH, link it once (`unlink` undoes it):

```sh
npm run link --workspace=@diffusionstudio/cli
```

Before sending a PR:

```sh
npm run check    # typecheck all workspaces
npm run lint     # lint all workspaces
npm run test     # ensure tests are green
```

## License

[MPL-2.0](LICENSE)

The brand assets in [apps/desktop/assets](apps/desktop/assets) are not covered by this license. Copyright (c) Diffusion Studio Inc. All rights reserved.
