# `/orbital-animation` — Cartoons and Motion Graphics

Makes animated films and motion graphics as Orbital source: characters, worlds and titles drawn in code, driven by the playhead, editable in the app. Nothing outside Orbital is needed: no Remotion, HyperFrames, Manim or separate renderer, and no finished MP4 dropped onto the timeline.

Read [editor.md](editor.md) first; this page adds what animation needs.

## Trigger

- User invokes `/orbital-animation`, or asks for a cartoon, an animated story, an animated character or mascot, a hand-drawn, cut-paper or pixel look, or for motion graphics: kinetic type, an animated chart, a logo sting, an animated diagram or map.
- Not for cutting footage, which is [editor.md](editor.md).

## Input

- `projectDir`: a new or existing Orbital project folder, outside cloud-synced folders.
- `brief`: subject, length, format and look. Choose sensible values for what is missing and say which you chose.
- Optional: a script, a voice recording, music, character references, brand tokens (`FRAME.md`).

## Tool Contract

### 1. Pick the technique

| The brief | Build it with | Start from |
| --- | --- | --- |
| Cartoon, character, illustrated world | Canvas 2D in one `<surface>` | [12-cartoon.tsx](../examples/12-cartoon.tsx) |
| One short title, counter, bar chart or logo lockup | A ready block: `orbital registry add <id> --dir <projectDir>` | [blocks](../blocks/README.md) |
| Repeated vector shapes, gradient fills or stroke reveals | `orbital registry add vector-art --dir <projectDir>` | [Vector drawing and fills](../blocks/README.md#vector-drawing-and-fills) |
| Several of these in one film, or a line drawing itself | `<text>`, `<rect>`, `<path>` with `<keyframeTrack>` | [13-motion-graphics.tsx](../examples/13-motion-graphics.tsx) |
| Logo that draws or morphs, route on a map | `<path>`: a `d` track morphs, a `trimEnd` track draws on | [path.md](../reference/jsx/path.md#animating-the-outline) |
| Interface, card or layout in motion | `<html>` and a paused anime.js timeline | [05-anime-timeline.tsx](../examples/05-anime-timeline.tsx) |
| 3D object, low-poly or voxel world | Three.js in a `<surface>` | [06-three.tsx](../examples/06-three.tsx) |
| Glow, distortion, treatment over a picture | `<shaderPaint>` | [08-shader-paint.tsx](../examples/08-shader-paint.tsx) |

Prefer elements with keyframes when they can do the job: the user can move and retime each one. A surface is a single clip on the timeline, so use it when shapes must bend, and hoist its look, colors and copy as `@inspect` constants. Mix them freely: titles as `<text>` above a drawn film.

### 2. Plan before drawing

Write `storyboard.md` in the project: one sentence of story, then a table of beats with time, what the viewer sees, camera and sound.

- One change per film: someone wants something, something gives, the last picture answers the first.
- Find one idea that belongs to the look and the story, and let it carry the film: in cut paper, a star that falls leaves a star-shaped hole in the sky and is put back into it.
- Give every beat its own change in at least two of these: pose, expression, framing, light. Two beats that would capture as the same picture are one beat.
- Move the camera for a reason: wide to place the subject, closer for the emotional beat, wide again to let go.
- Show the subject moving in the first second. Hold the last picture for at least a second.
- For a film longer than about 15 seconds, let the user pick a direction before you build, unless they gave a script or asked for no stops.

### 3. Prove one still

Copy the example into the project's `index.tsx`, then draw the main character in its world at one beat and capture that single frame. Fix the look here, while it is cheap.

### 4. Animate

In `12-cartoon.tsx` keep "Tools" and "Looks", and replace "Character", "World" and "Timeline".

- **Pure frames.** A picture depends on the frame number and nothing else. No `Math.random()`, `Date.now()`, `requestAnimationFrame`, and no state carried from the frame before: capture and export mount the file afresh and may start anywhere. Use the seeded `rng(name)`.
- **A pose is data.** Give the character one drawing function that takes a pose (squash, gaze, eyes, reach), and key the numbers. Never redraw the character per scene; that is how it stops looking like itself.
- **One beat table.** Keep story times in one object (`AT`) and write every key relative to it, so retiming one beat moves everything that belongs to it.
- **All shapes through `mark()`.** It holds the look. A new look is a new branch there, never a change to the drawings.
- **On twos.** Hold character drawings for two frames, move the camera on every frame, and re-ink the wobbling line about ten times a second.
- **Weight.** Wind up before a move, travel on an arc, squash on landing, settle with a spring, and let what is hit react. Tails, ears and cloth follow late.
- **Feet stay put.** Drive the walk cycle from distance covered, not from time, or the feet slide.
- **Depth.** At least three layers at different camera depths.
- **Acting.** Eyes and head lead, the body follows. Change the face at each turn of the story: curious, surprised, tender, glad.
- **Light tells the story.** A glowing thing lights what is near it, the face, the ground, the closest leaves, and that light travels with it.
- **Contact.** Hands, paws and mouths touch what they hold; nothing floats beside them.
- **Alive when still.** Breathing, a blink, a slow tail: a hold is never a frozen picture.

Built-in looks: `cut-paper`, `sketchbook`, `rubber-hose` (a 1930s print) and `pixel`. Describe a look by its craft, not by a studio, channel or game the user does not own.

For motion graphics, take durations, staggers, holds and transitions from [motion-graphics.md](../guides/motion/motion-graphics.md) and curves from [easings.md](../guides/motion/easings.md).

### 5. Sound

Put voice, music and effects in as separate `<audio>` elements in the scene; see [audio.md](../reference/jsx/audio.md). When there is narration, transcribe it first and take the beat times from the words. Without sound files, deliver silent and say so; never claim a sound that has no `<audio>` element.

### 6. Check and look

Over MCP call the `open`, `check` and `capture` tools. From a shell (the command is `diffusion` where `orbital` is not installed):

```sh
orbital open -b <projectDir>
orbital check <sceneId> --json
orbital capture <sceneId> -t <beat times...> --json
```

Exit codes: `0` success, `2` invalid input, `3` check or render failure, `4` cancelled.

## Output Schema

The project folder holds `index.tsx` and `storyboard.md`. Report the beats, the files changed and the captures, with the `CliEnvelope` v1 of the last check:

```json
{
  "schemaVersion": 1,
  "command": "check",
  "status": "ok",
  "exitCode": 0,
  "data": { "stats": { "nodes": 2, "duration": 10 }, "issues": [] }
}
```

## Verification

`check` sees a drawn film as one surface: it cannot tell a good picture from an empty one. Look at the captures.

- Capture every beat, and for each fast move the wind-up, the middle and the landing.
- Put the beats side by side: each one reads as a different picture, and the story is clear without words.
- The character has the same shape, colors and proportions in every frame.
- For a cut, capture the frame before it, the cut and the frame after. A scene ends before its `end`, so ask for the last frame, not the end time.
- For 9:16, read every title, number and label at phone size without zooming.
- Nothing important is cropped, hidden behind something else, or lost against its background.
- Neighbouring frames of a walk show the planted foot in the same place on the ground.
- Two captures of the same time are identical. If not, something in the drawing is random or keeps state.

## Recovery

- Blank surface: read the `logs` tool. Usually the drawing threw, or the effect never reads `frame()`.
- Edges swim or flicker: the seed changes between frames. Seed by shape name, not by position or time.
- Soft picture in a larger export: size the canvas by `useResolution()` inside the effect.
- Slow preview: draw fewer points, skip what is off screen, draw still layers once into an `OffscreenCanvas`.
- `APP_NOT_RUNNING`: start Orbital, then retry.

## User Confirmation Required

- Before replacing scenes or assets the user made.
- Before anything that costs credits (generated voice, music, images or video) and before exporting a video.
- Before imitating a protected character or a named brand's style.
