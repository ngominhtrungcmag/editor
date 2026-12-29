# production

A film production the app keeps and judges itself: its creative intent, its shot plan and the state that follows from what the app has recorded. The app takes its own pictures and records its own verdicts; see [the harness architecture](../../film-harness/ARCHITECTURE.md). Shot work is in [`shot`](./shot.md).

| | |
| --- | --- |
| MCP tool | `production` |
| CLI | none |

## Input

| Field | Type | Description |
| --- | --- | --- |
| `operation` | `"create" \| "plan" \| "status" \| "finalize" \| "resume" \| "cancel"`, required | `create` it from an intent; `plan` replaces every shot and waits for a person; `status` reads it; `finalize` checks the exported video; `resume` lists interrupted work; `cancel` ends it |
| `dir` | `string` | absolute path of the project folder; omit it for the project this session works in |
| `productionId` | `string` | a specific production; omit it for the project's current one |
| `intent` | `CreativeIntent` | create: required |
| `shots` | `ShotContract[]`, 1-100 | plan: required |
| `path` | `string` | finalize: required, absolute path of the exported video. It is the file to be checked, not proof of anything |

`CreativeIntent` and `ShotContract` are defined in `packages/dapi/src/production.ts`; their full JSON Schema is in `tools/list`. Unknown keys are refused at every depth.

## Approval

No operation approves a plan, a shot or the film, grants more retries or restores a checkpoint, and no tool input accepts a status, a gate result or evidence. A person approves the plan in the app's Film tab, decides shots that wait for a person and grants retries there. The app itself approves a shot whose gates all pass.

## Output

A JSON object: the whole production (state, intent, every shot with its contract, what is missing, history, usage). `plan` adds `waitingForApproval`, `resume` adds `resumed`, the interrupted jobs.

## Errors

Fails when a required field is missing, a key is unknown, `dir` is not a project folder, no project is open and `dir` is omitted, or several are open and the session has not settled on one. Also when the project has no production (any operation but `create`), when it already has an active one (`create`), and when a `plan` repeats a shot id or the production is closed. In a build without the production engine every call fails as unsupported.
