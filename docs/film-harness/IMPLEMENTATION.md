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
node tests/film-harness/render-probe.mjs <png-dir>           # renderer: capture parity, tracks, video decode, 3D facing
node tests/film-harness/pictures.mjs [fixture ...]           # measured gates on every fixture variant
FILM_REVIEWER=scripted node tests/film-harness/slice.mjs <out-dir> [composition-2d|spatial-orientation-3d]
node tests/film-harness/slice.mjs <out-dir>                  # real reviewer, uses the CLI sign-in in your HOME
FILM_BENCH_CLIENT=tests/film-harness/app-client.mjs node tests/film-harness/run.mjs measured
```

`render-probe.mjs` also needs ffmpeg.

## Evidence

The files under `/tmp` are local to the machine that ran them and are not in the repository.

### Unit tests

Run on 2026-12-29 at 23:10 with Node v26.15.1, using the commands above.

| Suite | Files | Tests passed | Failed |
| --- | --- | --- | --- |
| dapi: production, catalog | 2 | 9 | 0 |
| desktop: production, dapi production and docs, fixtures | 9 | 128 | 0 |
| agent-chat: review | 1 | 9 | 0 |
| web: Film tab model, 3D measurement | 2 | 11 | 0 |
| cli: skills | 1 | 6 | 0 |
| tests/film-harness | 3 | 10 | 0 |

Typecheck, lint, `review.real.test.ts` and `render-probe.mjs` were not run for this document. No saved log of a `render-probe.mjs` result was found (only its PNGs, in `/tmp/orbital-film-render/adapter-render/`).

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

- finalize: continuity (G6), picture match (G8), delivery (G9), against a real export;
- a person's approval of the final film;
- checkpoint restore;
- a person approving or rejecting a waiting shot, and granting retries;
- retry limit and no-progress holds, `resume`, carrying an approval over a change that leaves pictures identical.

### Not run

- **Benchmark agent arms** (`no-harness`, `skill-only`, `visual-feedback`, `complete`): not run. `run.mjs agent` imports `tests/film-harness/author.mjs`, which does not exist. There is no result on whether the harness improves what an agent makes.
- **Benchmark measured arm** with the app: no result found.
- **Human calibration** (`FILM_BENCH_LABELS`): no labels, no agreement figure.
