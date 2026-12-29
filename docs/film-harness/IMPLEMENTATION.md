<!-- This Source Code Form is subject to the terms of the Mozilla Public
     License, v. 2.0. If a copy of the MPL was not distributed with this
     file, You can obtain one at http://mozilla.org/MPL/2.0/. -->

# Film harness: implementation and evidence

Design: [ARCHITECTURE.md](./ARCHITECTURE.md). Known limits: [LIMITS.md](./LIMITS.md). Written on 2026-12-29 for branch `task/film-docs` at `41b680ad`.

## What was built

| Part | Where |
| --- | --- |
| Contracts: intent, shot plan, checks, gates, review answer | `packages/dapi/src/production.ts` |
| `production` and `shot` tools | `packages/dapi/src/tools/production.ts`, `apps/desktop/src/dapi/handlers/production.ts` |
| Engine, gates G0-G9, store, source hashing, IPC (main process) | `apps/desktop/src/production/` |
| Frame rendering, 2D and 3D measurement, export decoding (renderer) | `apps/web/src/dapi/handlers/production.ts`, `apps/web/src/dapi/lib/production-*.ts`, `packages/jsx/src/surface-inspection.ts` |
| Isolated visual reviewer | `packages/agent-chat/src/host/review.ts`, `apps/desktop/src/production/reviewer.ts` |
| Film tab | `apps/web/src/production/` |
| Agent guide and tool reference | `docs/skills/film-production.md`, `docs/reference/tools/{production,shot}.md` |
| Fixtures, app probes, benchmark runner | `tests/film-harness/` |

## How to run the checks

Unit tests, from the repository root (no app, no model):

```sh
(cd packages/dapi && npx vitest run src/production.test.ts src/catalog.test.ts)
(cd apps/desktop && npx vitest run src/production src/dapi/production.test.ts src/dapi/docs.test.ts src/film-harness.fixtures.test.ts)
(cd packages/agent-chat && npx vitest run test/review.test.ts)
(cd apps/web && npx vitest run src/production src/dapi/lib/production-three.test.ts)
(cd apps/cli && npx vitest run src/skills.test.ts)
npx vitest run tests/film-harness
```

A real model answering on real pictures, without the app:

```sh
(cd packages/agent-chat && ORBITAL_REAL_REVIEW=claude npx vitest run test/review.real.test.ts)   # or codex
```

Isolated Electron app (private profile and home, ports other than 3274/3275). Build the web entry first:

```sh
VITE_SUPABASE_URL=http://127.0.0.1:9 VITE_SUPABASE_ANON_KEY=x VITE_API_URL=http://127.0.0.1:9 npm run build:desktop -w @orbital/web
npm run build:agent-host -w @orbital/desktop                 # required for a real reviewer
node tests/film-harness/render-probe.mjs <png-dir>           # renderer: capture parity, tracks, video decode, 3D facing
node tests/film-harness/pictures.mjs [fixture ...]           # measured gates on every fixture variant
FILM_REVIEWER=scripted node tests/film-harness/slice.mjs <out-dir> [composition-2d|spatial-orientation-3d]
node tests/film-harness/slice.mjs <out-dir>                  # real reviewer, uses the CLI sign-in in your HOME
FILM_BENCH_CLIENT=tests/film-harness/app-client.mjs node tests/film-harness/run.mjs measured
```

`render-probe.mjs` also needs ffmpeg.

To try one `complete`-arm run with OpenCode v2 and a real reviewer:

```sh
out=$(mktemp -d)
printf '%s\n' '{"harness":"claude","model":"opus"}' > "$out/reviewer.json"
FILM_BENCH_CLIENT=tests/film-harness/app-client.mjs \
  FILM_BENCH_AUTHOR=opencode FILM_BENCH_MODEL=cpa-gui/gpt-6.2-sol FILM_BENCH_EFFORT=high \
  FILM_BENCH_OPENCODE_CONFIG="$HOME/.config/opencode/opencode.json" \
  FILM_BENCH_ARM=complete FILM_BENCH_FIXTURE=composition-2d \
  FILM_REVIEWER_SETTINGS="$out/reviewer.json" FILM_BENCH_OUTPUT="$out/raw" \
  node tests/film-harness/run.mjs agent > "$out/report.json"
```

For custom providers, the JSON config supplies only the selected provider to the isolated OpenCode process. The benchmark controls the MCP tools and permissions. Keep the raw output private: it includes source, rendered pictures, tool calls and model responses.

## Evidence

The files under `/tmp` are local to the machine that ran them and are not in the repository.

### Whole repository

On 2026-12-30, on the tree this document is committed with: `npm run check --workspaces` and `npx eslint .` report no errors (9 lint warnings), and `npm test` passes in every workspace.

### Real isolated app, whole flow with a final export

`slice.mjs <out> --finalize`, both fixtures, 2026-12-30. Besides what the next section lists, it exports the approved film with the app, finalizes it, approves it, restarts the app, and then checks that

- the approval carries over a comment-only edit after the restart;
- a 48 by 48 box drawn with ffmpeg on one frame that was never sampled fails G8 on that frame (worst area 0.138 in 2D and 0.214 in 3D, against 0.006 and 0.007 for the clean export; the limit is 0.04), and the final cannot be approved;
- restoring the checkpoint puts the approved source back byte for byte, leaves the shot `STALE`, and rendering takes the approval back;
- an overlay added to the source for one unsampled frame does not keep the approval.

| Reviewer | Runs | Result |
| --- | --- | --- |
| scripted | 10 in a row, both fixtures | 20 of 20 passed |
| claude, opus, 2.1.358 | 1, both fixtures | passed; four reviews of 7 to 11 s, 135521 tokens in and 2799 out |

Before that, most runs failed with "Project source changed during this operation". Three writers in the app were taken for the author: opening a project (its records), the compile (element ids, now written before the revision is taken) and the editor window (selection, timeline scroll). They no longer count.

### Real isolated app, real reviewer

Source: `/tmp/orbital-film-render/slice-real-native/calls.json` (47 entries), written by `slice.mjs`. It ran from 16:07:43 to 16:08:31 UTC; commit `41b680ad` was made a second later, and the log does not record which tree it ran. The reviewer was `claude`, model `opus`, version 2.1.358. One shot per fixture, 24 sampled frames per render.

| Fixture, variant | State | Gates that found something | Review time | Tokens in / out |
| --- | --- | --- | --- | --- |
| `composition-2d` wrong | `REVISION` | G3 fail: `check:third` (measured x 0.5273, y 0.1056; expected 0.333, 0.333 ± 0.025), `check:uncut` (top -0.0889), `requirement:shot:headroom`. G4 fail: one major reviewer finding | 12.4 s | 33793 / 1178 |
| `composition-2d` corrected | `APPROVED` | none | 8.0 s | 33868 / 519 |
| `spatial-orientation-3d` wrong | `REVISION` | G3 fail: `check:look` (measured 180°, expected 0° ± 8°), `requirement:intent:robot`, `requirement:shot:front`. G4 pass with two minor findings | 11.1 s | 33860 / 954 |
| `spatial-orientation-3d` corrected | `APPROVED` | none | 9.9 s | 33977 / 408 |

Four model reviews: 135498 input and 3059 output tokens; no cost was reported. Both fixtures ended `"result": "passed"`, which also asserts that:

- the wrong scene passed the ordinary `check` tool with no error;
- a second `review` of the same render left the shot in `REVISION`;
- restarting the app left the production state and `stateHash` unchanged;
- editing the source after approval made the shot `STALE`;
- a stored picture with one byte changed was refused (`Artifact hash mismatch`) and read again once restored.

The plan was approved through the real IPC channel, but the native dialog in the copied app was replaced by a scripted "Confirm". No person clicked anything, and the Film tab's buttons were not used.

### Real isolated app, scripted reviewer

`/tmp/orbital-film-render/slice-scripted/calls.json`: both fixtures passed. The reviewer passed every visual requirement without looking, so this shows the workflow and the measured gates, not visual judgement.

### Earlier attempts that failed

| `calls.json` under | Reviewer | Result |
| --- | --- | --- |
| `slice-first` | none reached | the test could not patch the native dialog in the bundled app |
| `slice-2d` | scripted | scripted answer refused as malformed; ended `NEEDS_HUMAN_REVIEW` |
| `slice-3d` | scripted | `check` failed: `No such node: "sentinel"` |
| `slice-verify` | scripted | 2D passed; 3D failed with the same error after restart |
| `slice-real` | real | 2D: `Agent host is unavailable`; 3D: the same on review, then the restart failed (`localStorage` access denied) |
| `slice-real-host` | real | both failed: `No isolated reviewer is available` |

In the two real-reviewer failures no visual requirement was passed: a shot waiting on one ended `NEEDS_HUMAN_REVIEW`, and a measured failure stayed `REVISION`.

### Measured gates on all fixtures

`/tmp/film-pictures/summary.json` (written 22:35:55 local, by `pictures.mjs`): 31 variants, 28 `ok`, 0 mismatch, 0 error, 3 `needs reviewer`. Only G1, G2, G3 and G5 are judged and no model runs. The three are the wrong variants of `lighting-material`, `multi-shot-continuity` and `wrong-timing`, whose defects these gates do not catch; this run does not show that a reviewer catches them. Later commits changed the engine and the export and continuity judging, and the run was not repeated.

### Covered by unit tests only

These use a fake renderer and reviewer, and have **not** been proven in the app:

- continuity (G6) between two shots, and a person settling an unjudged one;
- a person approving or rejecting a waiting shot, and granting retries;
- retry limit and no-progress holds, and `resume`.

### An agent working on its own

Claude Code (sonnet, low effort) was given `composition-2d` wrong, in the isolated app, once per arm. The operator had already approved the plan.

| Arm | What it did | Harness verdict | Time | Tokens | Cost |
| --- | --- | --- | --- | --- | --- |
| `complete` | read the status, edited, rendered, looked at two pictures, asked for the review | approved | 32.8 s | 199626 | $0.22 |
| `no-harness` | edited from the coordinates in the brief, saw no picture, and said so | rejected on G3 | 18.0 s | 33157 | $0.05 |

The app's reviewer is not in the cost. **This is not evidence that the harness makes better films**: both made the same edit, and the reviewer passed it once and failed it once, because the requirement "sit on the left third" can be read two ways. The fixture now says "centred on the left third line". One run per arm shows that the loop can be driven by an agent, nothing more.

### OpenCode author on the isolated app

OpenCode v2.7.0 with `cpa-gui/gpt-6.2-sol#high` repaired `composition-2d` and `spatial-orientation-3d`. In the `complete` arm it used the app's `shot` render and review tools, and both shots were already `APPROVED` when it exited. The `no-harness` author also repaired both shots; the runner rendered them and obtained approval after the author exited. The real reviewer was Claude Opus 2.1.358 throughout. This confirms OpenCode as a second author integration; those two fixture pairs alone do not show a quality improvement.

On 2026-12-30 the comparison expanded to 20 runs: one run in each of four arms on those two fixtures plus `camera-framing`, `kinetic-typography`, and `lighting-material`. The same OpenCode model and real reviewer were used throughout.

| Arm | Approved | Approved by the time the author exited | Median total seconds | Author tokens, total |
| --- | ---: | ---: | ---: | ---: |
| `no-harness` | 5/5 | 0/5 | 72.9 | 148,030 |
| `skill-only` | 5/5 | 0/5 | 47.5 | 181,985 |
| `visual-feedback` | 5/5 | 0/5 | 69.1 | 323,791 |
| `complete` | 5/5 | 5/5 | 44.9 | 653,936 |

All five complete-arm runs took one author render and one real review each. Median time is descriptive: arms shared the machine, and one `visual-feedback` render took about 148 s. The model provider did not report a dollar cost. The four arms tied on approval; sampled stills showed close results, and there was no independent human ranking. This measures whether the fixtures were repaired and approved, and does not establish that the harness makes better films. The local raw report is `film-benchmark.1WjE7U/trial.json` in the OpenCode temporary directory.

### Not run

- **Codex author.** Codex had no credits.
- Packaged build, light theme, screen reader.
- **Benchmark measured arm** with the app: no result found.
- **Human calibration** (`FILM_BENCH_LABELS`): no labels, no agreement figure.
