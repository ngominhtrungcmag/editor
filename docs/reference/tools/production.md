# production

A film production the app keeps and judges itself: its creative intent, its shot plan and the state that follows from what the app has recorded. The app takes its own pictures and records its own verdicts; see [the harness architecture](../../film-harness/ARCHITECTURE.md). Shot work is in [`shot`](./shot.md).

| | |
| --- | --- |
| MCP tool | `production` |
| CLI | none |

## Input

| Field | Type | Description |
| --- | --- | --- |
| `operation` | `"create" \| "plan" \| "status" \| "finalize" \| "resume" \| "cancel"`, required | what to do |
| `dir` | `string` | absolute path of the project folder; omit it for the project this session works in |
| `productionId` | `string` | a specific production; omit it for the project's current one |
| `intent` | `CreativeIntent` | create: required |
| `shots` | `ShotContract[]`, 1-100 | plan: required |
| `path` | `string` | finalize: required, absolute path of the exported video. It is the file to be checked, not proof of anything |

`CreativeIntent` and `ShotContract` are defined in `packages/dapi/src/production.ts`; their full JSON Schema is in `tools/list`. Unknown keys are refused at every depth.

## Approval

No operation approves a plan, a shot or the film, grants more retries or restores a checkpoint. A person does that in the app, and no tool input accepts a status, a gate result or evidence.

## Output

A JSON object describing the production, as compact as the operation allows.

## Errors

Fails when a required field is missing, a key is unknown, `dir` is not a project folder, no project is open and `dir` is omitted, or several are open and the session has not settled on one. In a build without the production engine every call fails as unsupported.
