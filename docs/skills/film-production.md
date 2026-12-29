# Film production

A film made through the `production` and `shot` tools: you write the plan and the source, the app renders, measures and reviews with its own pictures, a person approves. Field lists: [production](../reference/tools/production.md), [shot](../reference/tools/shot.md).

## When

A new film of several shots, or work on a project that already has a production. Not for a single edit, a title, a cut or a question about footage: use the ordinary tools.

## Loop

1. `production {operation: "create", intent}`. A project holds one active production; if `create` says it has one, use `status` and continue it. `cancel` only when the person asks.
2. `production {operation: "plan", shots}`.
3. **Stop and wait.** Tell the person to read the brief and the shots in the **Film** tab and press **Approve plan**. `shot render` fails until then.
4. Build the source, then `shot {operation: "render", shotId}`. Open the returned pictures once and look; fix what is plainly wrong before review.
5. `shot {operation: "review", shotId}`.
6. Unless it is APPROVED: `shot {operation: "brief", shotId}` gives each defect (frame, measured, expected, repair, source nodes) and why it is held. Fix the cause in the source, not the symptom, then render and review again.
7. When every shot is APPROVED on the current source, finalize (below).

## Finalize

Export one video into the project's `exports/` folder: exactly the planned shots, back to back in plan order, even across scenes. Then `production {operation: "finalize", path}` with its absolute path, and read the returned `gates`:

| Gate | On failure |
| --- | --- |
| `G6` continuity | the export was not checked. Fix the source, render and review the stale shots, export again |
| `G8` picture match | export again from the approved source, in plan order. If it cannot be decoded, export a readable file |
| `G9` delivery | export at the planned size, frame rate and duration, with audio if asked. If the intent is wrong, tell the person |

When all pass, a person approves the film in the **Film** tab; an unsettled `G6` is theirs to check. The film is not final before that.

## A plan that can be judged

- **Numbers over prose.** Whatever a number can settle is a check, measured on the render: `visible`, `inside-frame`, `position` and `size` (0..1 of the canvas, x/y the centre), `in-front`, `no-overlap`, `moves` (displacement from first to last frame), `max-step` (largest one-frame jump), `facing` (3D only, 0 faces the camera). `visible` does not notice a 2D subject covered by another: use `in-front` or `no-overlap`.
- **Words only for what must be seen**, one claim each, confirmable from still frames and with one possible reading: "sits on the left third" was once passed and once failed on the same picture, "centred on the left third line" cannot be. The reviewer hears nothing and sees motion only as separate frames: put motion in checks, and expect a sound requirement to wait for a person.
- **Gate:** `G0` creative intent, `G3` composition and camera, `G4` style, `G5` animation and timing, `G7` audio and narrative sync.
- `intent.mandatory` and `prohibitions` are judged on **every** shot: put only film-wide claims there, the rest in the shot.
- `severity`: `critical` and `major` block, `minor` is only recorded.
- **Frames** count from the scene's workarea start at the scene's frame rate (the clock `capture` uses), `end` exclusive: 3 s at 30 fps is `start: 0, end: 90`, last frame 89. Checks and `keyframes` (beats, extremes, transitions) lie inside the shot.
- `scene` and a subject's `node` are JSX ids. Every subject must be measurable, checked or not.
- **3D:** register the scene on the `surface` and name the object:

```tsx
let surface: SceneNode | undefined;
onMount(() => {
  // ...build the Three.js scene and camera, then:
  robot.name = "robot";
  surface!.inspection3D = { scene, camera };
});
// <surface id="stage3d" ref={surface} width={1280} height={720} />
```

The subject is then `{"node": "stage3d", "object3d": "robot"}`. `facing` measures the object's +Z axis. Skinned, instanced, batched and morphed meshes, lines and points are not measured.

## Example

`intent` goes to `create`, `shots` to `plan`. Unknown keys are refused.

```json
{
  "intent": {
    "objective": "Show a ball rolling in and a robot answering it.",
    "audience": "Children",
    "narrative": "A ball rolls to the right; a robot turns up to greet it.",
    "direction": { "camera": "Locked, eye level", "pacing": "Calm, one idea per shot" },
    "palette": ["#142034", "#ff6430", "#358aa3"],
    "typography": [],
    "mandatory": [{ "id": "look", "gate": "G4", "severity": "major", "text": "Saturated flat shapes stand out against a dark navy background." }],
    "preferences": [],
    "prohibitions": [{ "id": "no-text", "gate": "G4", "severity": "major", "text": "Any lettering or caption appears." }],
    "references": [],
    "delivery": { "width": 1280, "height": 720, "fps": 30, "durationSeconds": 6, "audio": false }
  },
  "shots": [
    {
      "id": "roll", "scene": "main", "start": 0, "end": 90, "purpose": "The ball arrives.",
      "subjects": [{ "id": "ball", "node": "ball", "description": "Orange ball" }],
      "requirements": [{ "id": "ground", "gate": "G3", "severity": "major", "text": "The ball rests on the ground line, not floating above it or sunk into it." }],
      "checks": [
        { "id": "inside", "kind": "inside-frame", "subject": "ball", "from": 0, "to": 90, "margin": 0.03, "severity": "critical" },
        { "id": "travel", "kind": "moves", "subject": "ball", "from": 0, "to": 90, "dx": 0.4, "dy": 0, "tolerance": 0.03, "severity": "major" },
        { "id": "smooth", "kind": "max-step", "subject": "ball", "from": 0, "to": 90, "limit": 0.02, "severity": "major" }
      ],
      "keyframes": [0, 45, 89], "continuity": [], "allowedDeviations": [], "forbidden": [], "references": []
    },
    {
      "id": "greet", "scene": "main", "start": 90, "end": 180, "purpose": "The robot faces the viewer.",
      "subjects": [{ "id": "robot", "node": "stage3d", "object3d": "robot", "description": "Blue robot head" }],
      "requirements": [{ "id": "face", "gate": "G3", "severity": "critical", "text": "Both eyes of the robot are visible on the side turned to the viewer." }],
      "checks": [
        { "id": "seen", "kind": "visible", "subject": "robot", "from": 90, "to": 180, "severity": "critical" },
        { "id": "front", "kind": "facing", "subject": "robot", "at": 150, "degrees": 0, "tolerance": 10, "severity": "critical" },
        { "id": "centre", "kind": "position", "subject": "robot", "at": 150, "x": 0.5, "y": 0.5, "tolerance": 0.05, "severity": "major" }
      ],
      "keyframes": [90, 150, 179], "continuity": [], "allowedDeviations": [], "forbidden": [], "references": []
    }
  ]
}
```

## Shot states

| State | What to do |
| --- | --- |
| `PLANNED` | render |
| `VISUAL_REVIEW`, `MOTION_REVIEW` | review |
| `REVISION` | `brief`, change the source, render. The same source is refused |
| `BLOCKED`, something could not be measured or evidence is missing | the review's gate reasons and `brief` name it: fix the node id, 3D registration or frames in the source, render. If the contract itself is wrong, tell the person before planning again |
| `BLOCKED`, retry limit | stop. Five failed reviews, or no progress over three, hold the shot; only a person grants more. Report what keeps failing and what you tried |
| `NEEDS_HUMAN_REVIEW` | stop and tell the person which shot and why. They approve or reject it in the Film tab. An unavailable or unsure reviewer also lands here |
| `STALE` | the source changed after approval: render again. Identical pictures and measurements keep the approval, otherwise review |
| `APPROVED` | leave it |

**Any** file change in the project makes approved shots `STALE` (notes too; not media in `exports/`). So finish the edits, then render every stale shot. A new `plan` discards all shot results and needs approval again. After an interruption, `production {operation: "resume"}` runs the unfinished work again.

## Never

- Claim or imply approval: report the state the app gives.
- Cover a scene with a reference, storyboard or earlier render. The app compares the files and fails the shot.
- Loosen or re-plan a contract to fit what was rendered. A plan changes when the person's wishes do.
- Edit after approval and report the film without a new render of each stale shot.

## Context

Use `shot brief` for defects, not `production status`, `shot list` or `shot get`, which repeat contracts and history. Open each new picture once, preferring defect frames and keyframes; re-reading an unchanged render tells you nothing.
