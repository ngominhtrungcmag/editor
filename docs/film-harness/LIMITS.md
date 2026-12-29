<!-- This Source Code Form is subject to the terms of the Mozilla Public
     License, v. 2.0. If a copy of the MPL was not distributed with this
     file, You can obtain one at http://mozilla.org/MPL/2.0/. -->

# Film harness: threat model and known limits

Checked against the code at `41b680ad`. "Approved" means that the recorded gates passed on the recorded pictures, not that the film is good.

## Threat model

In scope: an author agent, or project content, acting through the MCP tools, the CLI, project files and renderer code. No tool input carries an approval, a status or evidence; approvals go through IPC from the app's editor window and a native dialog.

Out of scope: a process running as the same user with a shell. It can edit `userData/production` (database and artifacts), patch the app or drive the UI. Rehashing artifacts catches casual tampering only.

Project code runs in the renderer that draws and measures its own pictures. Nothing sandboxes the two from each other. Whether hostile project code can alter a captured picture was not tested.

## What the plan is worth

- The same author writes the intent, the checks and the source. A weak plan passes a weak film; the person approving the plan is the only guard.
- `cancel` needs no person. A new production or a new plan starts with a fresh retry budget, though its plan needs approval again.

## Measurement

- **3D is opt-in and self-declared.** An author can register another scene or camera than the one drawn.
- Skinned, instanced, batched and morphed meshes, lines and points are not measured. Such a subject has no track, which blocks the shot.
- 3D bounds come from mesh bounding boxes, so round or irregular shapes measure larger than drawn. Occlusion is estimated on a 9 by 9 grid and ignores transparent blockers.
- 2D bounds are the node's box, not its painted pixels: an element that paints nothing can measure as visible. `visible` does not notice a 2D subject covered by another.
- `facing` measures the named object's +Z axis, whatever is modelled there.
- No depth, normal, silhouette or wireframe pass exists. The types name them; only `bounds` is implemented.
- The cover-up check (G2) matches only an image or video painted on top, at least 95% of the canvas and 0.98 opaque, whose file bytes equal a listed reference or an earlier render. A re-encoded, slightly smaller or canvas-drawn copy passes it.

## Review

- **The reviewer sees sampled stills and hears nothing.** At most 24 frames per shot, more only when the plan's mandatory frames exceed that. Sound and motion between samples are not judged; a G7 requirement rests on the model answering "uncertain".
- One model, one answer per render. It can be wrong, and text inside a picture can try to steer it; the instructions say to ignore it.
- **OpenCode and Antigravity cannot review**: their built-in tools and session storage cannot be switched off. With no other ready vision harness, shots wait for a person.
- The reviewer is chosen by `userData/production/reviewer.json`, or else the first ready harness. No screen sets it.
- Pictures, references and contracts are sent to the model provider of the signed-in harness.
- **References must be PNG** inside the project.

## Continuity and export

- Continuity (G6) is judged only for keys shared by two or more shots, from the first and last sample of each. A person approving the final film may settle an unjudged G6, never a failed one.
- G8 compares only the frames sampled for review. A change on any other frame goes unseen.
- The thresholds are 0.02 mean difference for the whole picture and 0.04 for the worst of 16 by 9 areas. 0.04 was measured on flat drawings with H.264 (CRF 18 to 35) only; the measuring script is not in the repository. Grain, fine texture or another codec may fail a good export, and a small or low-contrast addition may pass.
- G9 checks size, frame rate, duration and that an audio track exists. It never listens to it.
- **A film spanning several scenes needs one exported file** holding the planned shots back to back, frames in plan order.
- finalize accepts any video file that passes. It does not prove that the app exported it.

## Source revision and recovery

- Not hashed: `node_modules` (the lockfile is), `.git`, `.orbital`, `.diffusion`, media under `exports/` not listed as assets, and assets or fonts loaded from a URL. A remote picture can change without making approvals stale.
- **Checkpoints hold text sources only**, not media. Restore does not delete files added since.
- Evidence, checkpoints and a copy of every export finalize checked are kept under `userData/production`; nothing prunes them.
