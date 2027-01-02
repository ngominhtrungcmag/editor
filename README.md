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

Use with Claude Code, Codex, Cursor, Copilot, or Gemini CLI. The app registers its MCP server with your agent, so just ask for what you want in plain language.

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

## Cartoons and motion graphics

The [animation skill](docs/skills/orbital-animation.md) teaches the agent to make cartoons, kinetic type, animated charts, counters and logo stings as editable source. It ships with the app and reaches every agent connected over MCP, so there is nothing to install.

**1. Ask for the film.** Say what it shows, how long it is, the format and the look:

```text
Make a 20-second cartoon about a robot that plants a tree. Cut-paper look, 16:9.
```

```text
Make an 8-second vertical motion graphic: the title "Small steps add up", then a bar chart of 42, 68, 84 and 96 for Q1 to Q4.
```

In the app's chat you can also open **Video setup** and pick **Motion graphics**. If your agent does not find the skill, for example because the installed build is older, give it the file: `Read <path to this repo>/docs/skills/orbital-animation.md, then make …`

**2. Pick a direction.** For films longer than about 15 seconds the agent shows you a direction before it builds. It writes the beats to `storyboard.md`, then builds, runs `check` and looks at captured frames.

**3. Adjust it yourself.** Change copy, colors and the cartoon look in the inspector, or drag and retime elements on the canvas and timeline. Ask for the export when you are happy with it.

| You want | Starts from |
| --- | --- |
| A cartoon in a `cut-paper`, `sketchbook`, `rubber-hose` (1930s) or `pixel` look | [12-cartoon.tsx](docs/examples/12-cartoon.tsx) |
| Several motion graphics in one film | [13-motion-graphics.tsx](docs/examples/13-motion-graphics.tsx) |
| One title, counter, bar chart or logo lockup | A ready [block](docs/blocks/README.md): `kinetic-title`, `count-up`, `bar-chart`, `logo-sting` |

To add a block to a project by hand:

```sh
diffusion registry search
diffusion registry add bar-chart --dir ~/Projects/my-video   # copies the source to src/blocks
```

Then import it in `index.tsx`; the copied `bar-chart.demo.tsx` shows how. Sound is optional: supply audio files or ask for generated voice and music, which can cost credits.

## Made with Diffusion Studio

Both were created by prompting. The compositions are published in [diffusionstudio/open-projects](https://github.com/diffusionstudio/open-projects):

| [Launch video](https://github.com/diffusionstudio/open-projects/tree/main/launch-video) | [Raise announcement](https://github.com/diffusionstudio/open-projects/tree/main/raise-announcement) |
| --- | --- |
| <img src="assets/launch-video.gif" alt="Launch video" width="420" /> | <img src="assets/raise-announcement.gif" alt="Raise announcement" width="420" /> |

## How it works

Orbital Studio uses [SolidJS](https://www.solidjs.com) modules as the document source. Think IDE, but it renders a video canvas instead of text.

Editing works both ways: change something on the canvas and the code updates; change the code and the canvas redraws.

The desktop app includes command-line tools that let agents watch and listen to footage, edit it on a timeline, and render the result.

The desktop distribution uses Electron as its only native host.

## Compositions as code

Open `MyVideo/MyVideo.orbital` from **File → Open Project** (⌘O / Ctrl+O), double-click it in Finder or Explorer, or drop it onto Orbital Studio. From a shell, use `orbital open MyVideo/MyVideo.orbital`.

**New** starts a draft. **Save** (⌘S / Ctrl+S) asks for its location once, then flushes pending edits. Orbital also saves as you edit. For an existing project, use **Open Folder** or `orbital open MyVideo`. Orbital creates a project document inside the folder, importing legacy identity, entry and export settings. Version 1 shortcuts still work and are left in place.

```text
MyVideo/
  MyVideo.orbital   # identity, display name, entry, manifest path and settings
  index.tsx         # editable composition
  package.json      # npm scripts and dependencies, when needed
  assets.yml        # library paths and media links
  assets/           # local media, created as needed
  exports/          # default render destination
```

Keep the folder together. **Save As** (⇧⌘S / Ctrl+Shift+S) opens an independent copy and keeps external links. **Collect Project** creates a copy with linked local files under `assets/` and leaves the original open. URLs still need a connection. Collect covers the media library; absolute paths written directly in JSX remain unchanged. Use **Relink** for missing files or **Replace source** in the library. Saving source changes recompiles the entry file and mounts it directly into the editor's ECS.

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
| `orbital open` | Launch the app and open a `.orbital` file or open or create a project folder |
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
| `apps/desktop` | `@diffusionstudio/desktop` | Electron shell hosting the editor |
| `apps/cli` | `@diffusionstudio/cli` | The `diffusion` CLI (`dapi` alias): a client of the app's MCP server |
| `packages/runtime` | `@diffusionstudio/runtime` | Headless editor runtime: the koota world, traits, actions, systems, media decoding, capture. No DOM, no Solid |
| `packages/reconciler` | `@diffusionstudio/reconciler` | Evaluates a compiled project bundle and reconciles its element tree onto runtime entities, via Solid's universal renderer |
| `packages/jsx` | `@diffusionstudio/jsx` | The authoring API: element vocabulary and types |
| `packages/assets` | `@diffusionstudio/assets` | A project's asset library: the `assets.yml` manifest, content hashing, probing, resolution |
| `packages/encoder` | `@diffusionstudio/encoder` | Offline video/audio/image encoding over runtime worlds (mediabunny) |
| `packages/koota-solid` | `@diffusionstudio/koota-solid` | Solid bindings for koota, ported from `@koota/react` |

## Contributing / local setup

Requirements: Node 20+ and npm.

```sh
git clone https://github.com/ngominhtrungcmag/editor.git
cd editor
npm install

cp apps/web/.env.example apps/web/.env   # required: the app won't run without it

npm run dev
```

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

The contributor lint/test commands include the source-only
[architecture guardrails](docs/ARCHITECTURE-GUARDRAILS.md). To run only the
guardrails without installing Electron or the full workspace:

```sh
npm ci --prefix scripts/architecture --ignore-scripts --workspaces=false
npm run lint:architecture
npm run test:architecture
```

These tests do not replace workspace typechecks or native release acceptance.

## Credits

Export motion blur follows the subframe approach of [seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) by Tong Duc Thanh Nam (Apache-2.0). The implementation is our own; no seek2mp4 code is included.

## License

[MPL-2.0](LICENSE)

The brand assets in [apps/desktop/assets](apps/desktop/assets) are not covered by this license. Copyright (c) Diffusion Studio Inc. All rights reserved.
