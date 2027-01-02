<!-- This Source Code Form is subject to the terms of the Mozilla Public
     License, v. 2.0. If a copy of the MPL was not distributed with this
     file, You can obtain one at http://mozilla.org/MPL/2.0/. -->

# Film harness: threat model and known limits

"Approved" means that the recorded gates passed on the recorded pictures, not that the film is good.

## Threat model

In scope: an author agent, or project content, acting through the MCP tools, the CLI and project files. No tool input carries an approval, a status or evidence; approvals go through IPC from the app's editor window and a native dialog.

Out of scope: a process running as the same user with a shell. It can edit `userData/production` (database and artifacts), patch the app or drive the UI. Rehashing artifacts catches casual tampering only.

**A malicious project script can fake the renderer's answers.** Project code runs in the editor's own renderer, which draws, measures, hashes and compares the pictures. Nothing sandboxes them from each other. Closing this needs capture in a separate process.

## What the plan is worth

- The same author writes the intent, the checks and the source. A weak plan passes a weak film; the person approving the plan is the only guard.
- `cancel` needs no person. A new production or a new plan starts with a fresh retry budget, though its plan needs approval again.

## Measurement

- **3D is opt-in and self-declared.** An author can register another scene or camera than the one drawn.
- Skinned, instanced, batched and morphed meshes, lines and points are not measured. Such a subject has no track, which blocks the shot.
- 3D bounds come from mesh bounding boxes, so round or irregular shapes measure larger than drawn. Occlusion is estimated on a 9 by 9 grid and ignores transparent blockers.
- A 3D `visible` check whose occlusion was not sampled blocks the shot.
- Frame hashes repeat at 720 pixels high. A 3D scene drawn larger than that and scaled down was not tested; if it does not repeat, unchanged shots are reviewed again.
- 2D bounds are the node's box, not its painted pixels: an element that paints nothing can measure as visible. `visible` does not notice a 2D subject covered by another.
- `facing` measures the named object's +Z axis, whatever is modelled there.
- No depth, normal, silhouette or wireframe pass exists. The types name them; only `bounds` is implemented.
- The cover-up check (G2) looks only at an image or video covering at least 80% of the canvas at a sampled frame. It fails one painted on top (nothing over it at half opacity or more on 5% of the canvas), and holds for a person one painted underneath, when its bytes equal a reference or an earlier render.
- Re-encoded or resized copies are matched by decoded pixels against the references and the last 100 pictures of this shot, for at most 32 files of up to 32 MB. Copies of other shots' renders, videos, formats the app cannot decode, smaller or canvas-drawn copies pass it. A file an earlier render already drew full-frame is not compared with that render.
- A shot that is nothing but one full-frame image looks like a copy of it: if the same pixels later arrive as a different file, G2 fails.
- Anything taken from a URL blocks G2, as far as the renderer reports it.

## Review

- **The reviewer sees sampled stills and hears nothing.** At most 24 frames per shot, more only when the plan's mandatory frames exceed that. Sound and motion between samples are not judged; a G7 requirement rests on the model answering "uncertain".
- Malformed review JSON gets at most one correction. A live, uncompacted Claude or Codex thread (including local Codex) receives only the validation error and a reference to its original evidence. Pi runs each isolated send in a separate process; it and unknown or compacted sessions need the full data and original images again. Switching candidates always sends the evidence anew. Fewer duplicate attachment bytes at this boundary do not measure billed tokens: providers can still replay or cache conversation history.
- The Film tab totals **reported** token usage per review job, including failed validation, candidate fallback and the last usage received before cancellation. A reported subtotal is not a bill: a provider can omit counts or stop before reporting them. Unreported fields are unknown, not zero. Cached reads are included in input, not added twice; reasoning output is shown separately only when supplied. Claude stream updates are cumulative within an assistant message, Codex reports request updates with a running thread total, and Pi supply varies by provider. No prices or token estimates are derived from text, PNG bytes, or context-window progress. The usage record contains model IDs and numeric counters, not the prompt or media.
- One model, one answer per render. It can be wrong, has passed and failed the same picture on an ambiguous requirement, and text inside a picture can try to steer it; the instructions say to ignore it.
- **OpenCode and Antigravity cannot review**: their built-in tools and session storage cannot be switched off. With no other ready vision harness, shots wait for a person.
- The reviewer is chosen by `userData/production/reviewer.json`, or else the first ready harness. No screen sets it.
- Pictures, references and contracts are sent to the model provider of the signed-in harness.
- **References must be PNG** inside the project. Their hashes are fixed when the plan is submitted: a changed file stops render, review and carry-over until it is restored or the plan is submitted again.
- A shot needing more than 60 mandatory pictures, or a plan whose length differs from `delivery.durationSeconds` by more than one frame, is refused.

## Continuity and export

- Continuity (G6) is judged only for keys shared by two or more shots, from the first and last sample of each. A person approving the final film may settle an unjudged G6, never a failed one.
- G8 compares every frame of the export, at 360 pixels high, with the source drawn again, and the sampled frames at 720 with the stored pictures. Sound is not compared.
- The thresholds are 0.02 mean difference for the whole picture and 0.04 for the worst of 16 by 9 areas. 0.04 was measured on flat drawings with H.264 (CRF 18 to 35) only; the measuring script is not in the repository. Grain, fine texture or another codec may fail a good export, and a small or low-contrast addition may pass.
- G9 checks size, frame rate, duration (against the shots' total and the requested one) and that an audio track exists. It never listens to it.
- **A film spanning several scenes needs one exported file** holding the planned shots back to back, frames in plan order.
- finalize accepts any video file that passes. It does not prove that the app exported it.

## Source revision and recovery

- Hashed: the project folder, the asset library it uses, and every file the app's compile reads, wherever it is. Otherwise not hashed: `node_modules` (the lockfile is), `.git`, `.orbital`, `.diffusion`, and media under `exports/` not listed as assets.
- Not counted, because the app writes them: a project's id, name, scripts and export settings, and on built-in lowercase tags `selected`, `clipHeight`, `expanded`, the scene's `timeline` and `playhead` and the stage's `camera`. `active` counts, so opening another scene makes shots `STALE`; rendering them again takes the approval back when no frame changed.
- Not seen: files a babel plugin or `tsconfig` outside the project reads, and a new file outside the project that would take over an import without any hashed file changing. While a project does not compile, files outside the folder are not hashed.
- **Checkpoints hold text sources in the project folder only**, not media, nor imported files under `.orbital`, `.diffusion`, `node_modules` or outside the project. Restore does not delete files added since.
- Evidence, checkpoints and the export copy of every committed final review are kept under `userData/production`; nothing prunes them. Copies from a finalize that did not commit are deleted.
