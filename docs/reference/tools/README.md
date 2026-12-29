# Orbital Studio tool reference

Orbital Studio exposes one set of tools through MCP and the CLI.

- **MCP.** Copy the MCP configuration from Orbital Studio Settings. The bundled `orbital mcp` command serves tools over stdio. A connected agent gets the tool descriptions and schemas in `tools/list`, plus instructions that give the path of these docs in the installed app.
- **CLI.** The bundled `orbital` client wraps the tools as commands for shells, scripts and CI. `orbital <command> --help` prints the description and field help.

The Electron app uses `diffusion` (alias `dapi`) and serves MCP at `http://127.0.0.1:3274/mcp` over Streamable HTTP.

MCP and the CLI validate against the same schemas and return the same structured results. The tool catalog lives in `packages/dapi`.

The JSX code syntax specified in [jsx/](../jsx/README.md) is **pseudo-SVG**, mirroring SVG's shape-and-paint model with the editor's own tags and props rather than the SVG spec. A project is a folder of that JSX, and **the source is the document**: the app compiles the entry file and renders every element into an editable node, and edits made on the canvas are written back to the element that authored them. So the loop is [`open`](./open.md) once, then edit the files — there is no tool that pushes content into the app. What the tools do is read the running app ([`context`](./context.md), [`capture`](./capture.md), [`logs`](./logs.md)), inspect media, and list what a declaration may name.

## Names

A tool is named as MCP lists it, and the CLI spelling follows from the name:

- The tool name is the command: `grab` is `orbital grab`.
- A tool's first field is the positional argument: `capture`'s `id` is `orbital capture <id>`.
- Every other field is an option in kebab-case: `perSheet` is `--per-sheet`, `separate` is `--separate`. Short forms are listed on each page.
- Times are written the same way everywhere: seconds (`1.5`), frames at the project's rate (`45f`), or a clock string (`1:30`, `00:01:30`). Times in **results** are plain seconds.

## Results

Every tool returns one JSON object, its *structured content*. Over MCP that is the result's `structuredContent`, repeated as a text block for clients that ignore structured content; the CLI prints it to stdout, unchanged. Tools that render images (`capture`, `grab`, `filmstrip`, `waveform`, `screenshot`) write PNGs to disk and return their paths; over MCP a result of at most four images also carries them inline as image content (one over a megabyte as a JPEG copy), so a contact sheet arrives in context without opening anything.

## Errors

A failure is a sentence written to be read, e.g. `No project open — run open first`. Over MCP it arrives as a tool result with `isError: true`, not as a protocol error; the CLI prints it to stderr and exits `1`. Each page's Errors section lists what the tool fails on; only the delivery differs by surface.

Every tool runs inside the app. From a shell on macOS, `orbital open` launches Orbital Studio or surfaces the running instance. Run it first if a tool command reports that the app is down.

## The tools

| Tool | CLI | Does |
| --- | --- | --- |
| [`open`](./open.md) | `orbital open` | Open project |
| [`context`](./context.md) | `orbital context` | App context |
| [`outline`](./outline.md) | `orbital outline` | Timeline outline |
| [`capture`](./capture.md) | `orbital capture` | Capture frames |
| [`check`](./check.md) | `orbital check` | Check structure |
| [`export`](./export.md) | `orbital export` | Export scene |
| [`notes`](./notes.md) | | Shared notes |
| [`production`](./production.md) | | Film production |
| [`shot`](./shot.md) | | Production shot |
| [`probe`](./probe.md) | `orbital probe` | Probe media |
| [`grab`](./grab.md) | `orbital grab` | Grab frames |
| [`transcribe`](./transcribe.md) | `orbital transcribe` | Transcribe speech |
| [`filmstrip`](./filmstrip.md) | `orbital filmstrip` | Filmstrip preview |
| [`waveform`](./waveform.md) | `orbital waveform` | Waveform preview |
| [`listen`](./listen.md) | `orbital listen` | Listen to audio |
| [`generate`](./generate.md) | `orbital generate` | Generate media |
| [`job`](./job.md) | `orbital job` | Generation job |
| [`logs`](./logs.md) | `orbital logs` | App logs |
| [`screenshot`](./screenshot.md) | `orbital screenshot` | Window screenshot |
| [`window`](./window.md) | `orbital window` | App window |
| [`fonts`](./fonts.md) | `orbital fonts` | Fonts |
| [`report`](./report.md) | `orbital report` | Report a bug |

How the surface is divided:

- **The project loop.** [`open`](./open.md) a folder, edit its JSX, [`context`](./context.md) for what the source cannot say, [`capture`](./capture.md) and [`check`](./check.md) to verify, [`export`](./export.md) when asked.
- **Media inspection** ([`probe`](./probe.md), [`grab`](./grab.md), [`transcribe`](./transcribe.md), [`filmstrip`](./filmstrip.md), [`waveform`](./waveform.md), [`listen`](./listen.md)): a file by path, without adding it to the project. Absolute paths and URLs work with or without an open project; library paths (`b-roll/clip.mp4`) need one.
- **Generation.** [`generate`](./generate.md) runs a model of the Diffusion Studio API (images, video, music, speech, and tools such as upscaling) on the account's credits, or a model on this machine for free (with `estimate`, it only prices the request) — [`sam-2.1`](./segment.md) segments and tracks an object in footage, making the mask file a `<mask src>` names; poll [`job`](./job.md) until it has ended, and its files are saved into the library or a directory. The models and their fields are in [models.md](../models.md).
- **What a declaration may name.** [`fonts`](./fonts.md).
- **The app and the machine.** [`logs`](./logs.md), [`screenshot`](./screenshot.md), [`window`](./window.md), [`report`](./report.md).

## Downloading footage

There is no download tool, and none is needed: run **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** from a shell. It handles YouTube, TikTok, Instagram, Vimeo, X, direct media links and most other sites, and a download that lands under the project's `assets/` folder is a library asset (see [jsx/media.md](../jsx/media.md)).

## Shared types

```ts
Asset = { id: string; path: string; type: string }  // asset ids are content hashes; `path` is the library path
Time  = number | `${number}f` | "MM:SS"              // seconds, frames at the project's rate ("45f"), or a clock string; see jsx/timing.md
NodeId = string                                     // an element's `id` in the project's JSX; `file:id` (`intro.tsx:hero`, the file name with its extension) when two files collide
```

Time inputs take the `Time` format unless noted otherwise.
