# production

A film production the app keeps and judges itself: its creative intent, its shot plan and the state that follows from what the app has recorded. The app takes its own pictures and records its own verdicts; see [the harness architecture](../../film-harness/ARCHITECTURE.md). Shot work is in [`shot`](./shot.md).

| | |
| --- | --- |
| MCP tool | `production` |
| CLI | none |

## Input

| Field | Type | Description |
| --- | --- | --- |
| `operation` | `"create" \| "plan" \| "status" \| "finalize" \| "resume" \| "cancel"`, required | `create` it from an intent; `plan` replaces every shot and waits for a person; `status` reads it; `finalize` checks the exported video; `resume` runs interrupted work again; `cancel` ends it |
| `dir` | `string` | absolute path of the project folder; omit it for the project this session works in |
| `productionId` | `string` | a specific production; omit it for the project's current one |
| `intent` | `CreativeIntent` | create: required |
| `shots` | `ShotContract[]`, 1-100 | plan: required |
| `path` | `string` | finalize: required, absolute path of the exported video. It is the file to be checked, not proof of anything |

`CreativeIntent` and `ShotContract` are defined in `packages/dapi/src/production.ts`; their full JSON Schema is in `tools/list`. Unknown keys are refused at every depth.

## Finalize

Needs every shot approved on the current source, and `path`, the absolute path of one video holding the planned shots back to back in plan order. Export into the project's `exports/` folder: media there does not change the source revision, while a video elsewhere in the project makes approved shots stale.

| Gate | Passes when | A failure asks for |
| --- | --- | --- |
| `G6` continuity | the reviewer finds shared continuity keys consistent, or no key is shared | a source fix, new renders and reviews, a new export. `G8` and `G9` are not judged |
| `G8` picture match | every approved sample frame matches the video | a new export from the approved source. `BLOCKED`: a file that can be decoded |
| `G9` delivery | size, frame rate, duration (within one frame) and audio presence match `intent.delivery` | an export with those settings |

A `G6` that no reviewer could settle does not stop the file checks. A person then approves the film in the Film tab, and approving an unsettled `G6` says they checked continuity themselves. The app stores its own copy of the checked file, and that copy is what is approved.

## Resume

Runs interrupted renders, reviews and finalizes again. A review whose source has changed since, and work on an approved or blocked shot, is not run.

## Approval

No operation approves a plan, a shot or the film, grants more retries or restores a checkpoint, and no tool input accepts a status, a gate result or evidence. A person approves the plan and the finished film in the app's Film tab, decides shots that wait for a person and grants retries there. The app itself approves a shot whose gates all pass.

## Output

A JSON object: the whole production (state, intent, every shot with its contract, what is missing, history, usage). `plan` adds `waitingForApproval`, `finalize` returns the production with the film's `gates`; `resume` adds `resumed`, the ids of the jobs it ran again.

## Errors

Fails when a required field is missing, a key is unknown, `dir` is not a project folder, no project is open and `dir` is omitted, or several are open and the session has not settled on one. Also when the project has no production (any operation but `create`), when it already has an active one (`create`), and when a `plan` repeats a shot id or the production is closed, and when `finalize` has no absolute path to a file or a shot is not approved on the current source. In a build without the production engine every call fails as unsupported.
