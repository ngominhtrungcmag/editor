# `blender`

Run the optional Blender Motion Graphics skill as an external renderer. These commands are local, do not use credits, and do not modify the Orbital timeline automatically.

## Prerequisites

Clone the upstream skill separately and pass its folder:

```sh
git clone https://github.com/Hash-7777/Opus-5.6_blender_motion_graphics_skill.git
orbital blender doctor --skill-dir ./Opus-5.6_blender_motion_graphics_skill --json
```

The CLI does not install dependencies or download models. `doctor` reports what is missing. In the Orbital Studio UI, **Set up** in the Blender tab downloads the skill and installs its Python packages for you; Blender itself is always installed by hand.

The desktop app looks on `PATH` first, then checks `/Applications/Blender.app` on macOS or the newest usable version under `Program Files\Blender Foundation` on Windows.

### Review a shot in the Blender tab

1. Choose a visual preset from the first-shot screen or **More → Browse templates**. It adds a brief to your draft. Edit it and send when ready.
2. Render a quick preview. Drag the seek bar to a moment you want to inspect. Select another rendered entry under **Versions** to compare at the same time. **Outdated** means the scene has changed since that render.
3. When satisfied, choose **Render final**. **Add final to timeline** always uses the current final render, even when you are watching a lower-resolution preview.

### Queue, render mode and troubleshooting

- In **Render queue**, select a shot to pause, resume or cancel it. Jobs run one at a time across open projects. Pausing stops the current render and retains completed frames. Resuming puts it at the end of the queue. The queue lasts until you quit Orbital; partial frames remain in the workspace.
- **Auto** uses the renderer’s device and parallelism heuristics. **Low load** limits Blender to one render process. **CPU (Cycles)** also disables Cycles GPU rendering; Eevee still uses the graphics device. Mode changes apply to new jobs.
- When a render fails, the shot shows a suggested next step. **Show log** provides the underlying error. For compatible GPU failures, you can retry with CPU for Cycles.

## Create a workspace

```sh
orbital blender create launch --where ./blender --skill-dir ./Opus-5.6_blender_motion_graphics_skill --json
```

This creates `./blender/launch`. The workspace contains the Blender Python scenes, sound, storyboard inputs and render configuration.

## Render a preview

```sh
orbital blender render ./blender/launch \
  --quality glance \
  --skill-dir ./Opus-5.6_blender_motion_graphics_skill \
  --json
```

Use `small` for an approved preview and `full` only for the final render. Keep renders shot-sized when possible.

A finished `small` or `full` render also joins its shots into `out/<quality>/film.mov`.

## Orbital handoff

After inspecting the preview, import the accepted output into the Orbital project's asset library:

```sh
orbital blender import ./blender/launch ./my-orbital-project \
  --source out/full/film.mov \
  --asset blender/launch.mov \
  --json
```

The command refuses path traversal and never overwrites an existing asset. The Blender source remains the editable sidecar; the imported video is a flattened media asset. In the Orbital Studio UI, **Add final to timeline** registers the asset and inserts it at the current playhead, creating a scene when needed. A changed render is saved as a new version (`launch-v2.mov`); existing clips keep their source until you update them.

To revise a shot, use **Show source folder** to find the Blender workspace, edit the sources there or in the shot’s **Agent** tab, then render a new final. Select the clips you want to update and choose **Update selected clips**. Orbital preserves their positions, timing, trim and effects. If the new render is too short, it leaves the clips unchanged. This action recognizes renders imported by this version of Orbital; for older clips, use the timeline’s asset picker to replace the source manually. Finish captions, audio, timing and final export in Orbital.

The command returns a versioned CLI envelope and bounds renderer logs to avoid flooding an agent's context.

## Prototype a shot with BOB

Keep the `.pipe` script and source textures in the shot workspace. The optional [BOB CLI](https://github.com/Bndrwe/bob/releases/tag/v2.0) creates a quick PNG preview and a multi-object GLB. Use `bob` on `PATH`, set `ORBITAL_BOB_BIN` to its executable path, or pass `--bob-bin <path>`. Use a new preview directory for each revision.

```sh
orbital blender bob preview ./shot/product.pipe --out-dir ./shot/preview-v1 --json
```

Import the GLB into Orbital for an asset preview or a still on the timeline. For a shot that needs Blender finishing, convert the approved `.pipe` revision into a new `.blend`. Using the source script gives the importer access to the original textures and scene settings. You can also pass a BOB `.glb`. For that input, a `.pipe` of the same name beside the GLB supplies extra scene hints when present.

```sh
orbital blender bob to-blender ./shot/product.pipe \
  --importer /path/to/bob/tools/blender/bob_import.py \
  --out ./shot/product-v1.blend --json
```

Use the importer from the [BOB v2.0 source](https://github.com/Bndrwe/bob/tree/v2.0/tools/blender). You can set `ORBITAL_BOB_IMPORTER` to reuse its path. Blender resolves from `--blender-bin`, `ORBITAL_BLENDER_BIN`, the macOS app bundle when present, or `PATH`. Each command has a two-minute limit and requires its output parent directory to exist.

To use the `.blend` with the film workspace renderer, place it under the film's `assets/`. In `scenes/<shot>.py`, load it with `bpy.ops.wm.open_mainfile(filepath=asset("product-v1.blend"))` after importing `bl_kit`. Load it before modifying the scene, apply the workspace render settings to the loaded scene, then call `go("<shot>")` as in the template. The renderer runs the Python shot file. After rendering, bring the clip into Orbital through the existing handoff above.

## Review a Blender session over MCP

Use the optional [rust-blender-mcp v0.8.0](https://github.com/EL4CTEO/rust-blender-mcp/releases/tag/v0.8.0) with Blender 4.2 or newer. Enable its Blender bridge using the upstream setup instructions. In Blender, open the shot and find the process ID in the MCP sidebar, or use `rust-blender-mcp instances`.

In Orbital's Blender tab, choose **More → Blender MCP…**, enter the PID, and select **Copy MCP config**. Paste the JSON into your external agent's MCP configuration. The equivalent setup by hand uses this local stdio server with the PID of your Blender session.

```json
{
  "mcpServers": {
    "blender-review": {
      "command": "dapi",
      "args": ["blender", "mcp", "--pid", "12345"]
    }
  }
}
```

Use absolute executable paths if your client has a different `PATH`. Orbital locates `rust-blender-mcp` on `PATH`, through `ORBITAL_BLENDER_MCP_BIN`, or through `--mcp-bin <path>`. Update the PID and reconnect when Blender restarts. The command attaches to the specified local process and disables Python execution with `--exec off`.

Start in the default read-only mode and use `scene`, `inspect`, `look`, or `measure` to review the shot. For editing, open a working copy of the shot in a separate Blender session and add `--edit` to the MCP arguments for that PID. This enables the upstream tools that edit scenes and write files. Save a new revision with `file` using `action: "save_copy"`, then point the film shot script at that revision for the existing render and timeline handoff.
