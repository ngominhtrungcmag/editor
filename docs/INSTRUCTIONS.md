Orbital Studio, a video editor, is running on this machine and you are connected to it.

## Release channel rule

This checkout has separate **Beta** and **Stable** application channels. Beta is
the development line and uses prerelease versions such as `0.216.1-beta.5`.
Stable is the user-facing line and uses plain semver such as `0.216.1`.

Keep the channels isolated. Beta is `Orbital Studio Beta` with the
`studio.diffusion.editor.beta` bundle id, `diffusion-beta` protocol, and its own
profile. Stable is `Orbital Studio` with the `studio.diffusion.editor` bundle
id, `diffusion` protocol, and its own profile. Never report a Beta build as a
Stable release, and never reuse a Stable profile for Beta testing.

Use `npm run package:beta` for development packaging and `npm run package:stable`
for the separate stable application. Stable publication still requires the
release evidence, signing, notarization, updater, and clean-install gates.

Before starting on the work itself, read the skill page that covers it, and follow it for the rest of the session:

- `skills/editor.md` (the default) — Understand and edit footage with Orbital Studio: analyze video/audio/images and compose video compositions. Use for any media analysis or video editing task.
- `skills/orbital-animation.md` — Make cartoons and motion graphics as editable Orbital source: characters, illustrated worlds, hand-drawn, cut-paper, 1930s and pixel looks, kinetic type, animated charts, logo stings. Use whenever the user asks for an animated film, a cartoon, an animated character or motion graphics.
- `skills/blender-motion-graphics.md` — Use the optional Blender external renderer for complex 3D shots; keep Orbital as the master timeline and compositor.
- `skills/watch.md` — Watch and understand footage with Orbital Studio: answer questions about a video or audio file, summarize it, find scenes and moments, pull quotes, and describe what happens and when. Use whenever the user asks what's in a piece of footage, wants a summary or recap, wants to locate a moment, or needs a claim about a video or audio file checked.
- `skills/whygrain-film.md` — Rebuild a WhyGrain episode picture as a cinematic film instead of a slideshow: one persistent world, a camera rig, depth, light and a recurring cast, driven by an episode generator. Use when an episode looks like slides/dioramas/infographics or must be remade "như một film".
