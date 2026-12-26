# `blender`

Run the optional Blender Motion Graphics skill as an external renderer. These commands are local, do not use credits, and do not modify the Orbital timeline automatically.

## Prerequisites

Clone the upstream skill separately and pass its folder:

```sh
git clone https://github.com/Hash-7777/Opus-5.6_blender_motion_graphics_skill.git
orbital blender doctor --skill-dir ./Opus-5.6_blender_motion_graphics_skill --json
```

The CLI does not install dependencies or download models. `doctor` reports what is missing. In the Orbital Studio UI, **Set up** in the Blender tab downloads the skill and installs its Python packages for you; Blender itself is always installed by hand.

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

The command refuses path traversal and never overwrites an existing asset. The Blender source remains the editable sidecar; the imported video is a flattened media asset. In the Orbital Studio UI, **Add to timeline** also registers the asset and inserts it at the current playhead, creating a scene when needed; a changed render is added as a new version (`launch-v2.mov`) and clips already on the timeline keep the old one. Finish captions, audio, timing and final export in Orbital.

The command returns a versioned CLI envelope and bounds renderer logs to avoid flooding an agent's context.
