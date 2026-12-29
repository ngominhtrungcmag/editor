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

## Quality bar

For any video, animation, graphic or design. The result is judged by how it looks, moves and sounds, not by how small the change is.

- **Craft is not scope creep.** Rules from other instruction files about minimal changes, least effort or narrow checks are for code maintenance; they do not limit the craft a picture gets. They still hold for unrelated files, and a small edit stays small.
- **Learn, then plan.** Before building something new, read the matching skill page and one worked example in full. Then write the plan: the idea, the beats with times, the palette, the camera, and what changes in each beat.
- **Never hand over a first draft.** `capture` every beat and the middle of each fast move, and look at the pictures. Name the three weakest things you see (composition, depth, light, character, timing, legibility, empty areas), fix them, and capture again: at least one such pass, at most three.
- **Unfinished work looks like this**, unless the brief asks for it: plain shapes on a flat background, one layout repeated for every beat, a camera that never moves, a character with one pose and one expression, default easing, frozen holds.
- **Finish the whole request**, then report what you looked at and any weakness that remains. A clean `check` is not proof that it looks good.
- **Brief workers for it.** When you start another agent on creative work, set its reasoning effort to high or above (some models default to low), and give it these rules and the skill page's absolute path.

## Spend context carefully

Every request rereads the whole conversation, so fewer requests and shorter results are what save tokens.

- **Batch.** Send independent tool calls together in one turn, join related shell commands into one, and make all edits to a file in one go before running `check`.
- **Ask the shared notes first.** `notes` with `operation: "find"` before reading source, scripts or docs you did not write in this session. Reread only the files a note lists as `stale`. After reading something large or settling a decision, `save` a short digest with its `files`.
- **Brief subagents with note keys**, not pasted files, and have them save what they learn and report back the key.
- **Find your way with `outline`**, not by reading the project's source: it lists scenes, times, text and the file behind each. Then open only the file you will change.
- **Read ranges, not files** (the skill page and example you work from are the exception), and keep logs and JSON dumps out of the conversation: filter them in the shell.
- **Verify in one call.** After an edit, `capture` with `check: true` and only the times you changed. The picture comes back in the result: do not open its file again.
- **Stop after three rounds of fixes.** If a review still finds problems after the third, report them and let the user decide.
- **Give the final review to a fresh subagent** when you can start one: hand it the brief and the scene id, and ask only for ranked problems with timecodes.
- **Keep a brief on disk.** Long conversations are compacted: write the plan and decisions to a file or a note as you go, and reread them after a compaction instead of the sources.

Before starting on the work itself, read the skill page that covers it, and follow it for the rest of the session:

- `skills/editor.md` (the default) — Understand and edit footage with Orbital Studio: analyze video/audio/images and compose video compositions. Use for any media analysis or video editing task.
- `skills/film-production.md` — A film of several shots, planned, rendered and judged through the `production` and `shot` tools, with a person approving. Use whenever the user asks for a film or story of several shots; not for a single edit.
- `skills/orbital-animation.md` — Make cartoons and motion graphics as editable Orbital source: characters, illustrated worlds, hand-drawn, cut-paper, 1930s and pixel looks, kinetic type, animated charts, logo stings. Use whenever the user asks for an animated film, a cartoon, an animated character or motion graphics.
- `skills/blender-motion-graphics.md` — Use the optional Blender external renderer for complex 3D shots; keep Orbital as the master timeline and compositor.
- `skills/watch.md` — Watch and understand footage with Orbital Studio: answer questions about a video or audio file, summarize it, find scenes and moments, pull quotes, and describe what happens and when. Use whenever the user asks what's in a piece of footage, wants a summary or recap, wants to locate a moment, or needs a claim about a video or audio file checked.
- `skills/whygrain-film.md` — Rebuild a WhyGrain episode picture as a cinematic film instead of a slideshow: one persistent world, a camera rig, depth, light and a recurring cast, driven by an episode generator. Use when an episode looks like slides/dioramas/infographics or must be remade "như một film".
