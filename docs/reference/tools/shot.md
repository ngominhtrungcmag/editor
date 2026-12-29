# shot

One shot of the project's current film production (see [`production`](./production.md)).

| | |
| --- | --- |
| MCP tool | `shot` |
| CLI | none |

## Input

| Field | Type | Description |
| --- | --- | --- |
| `operation` | `"list" \| "get" \| "render" \| "review" \| "brief"`, required | list the shots; read one; render it from the project's source; review the render against its contract; read the repair brief for its defects |
| `dir` | `string` | absolute path of the project folder; omit it for the project this session works in |
| `productionId` | `string` | a specific production; omit it for the project's current one |
| `shotId` | `string` | required for every operation but `list` |

Unknown keys are refused. No operation approves a shot: the app does when every gate passes, and a person decides one that waits in `NEEDS_HUMAN_REVIEW`. `render` and `review` need an approved plan.

## Output

A JSON object with `shots`: `list` returns every shot, the others the one asked for. `get` adds `gates`; `brief` puts `defects` and `reason` on the shot. `render` and `review` add `images: Array<{ timecode: string; path: string }>`, the pictures written to disk (inline only when there are four or fewer), and `samples`, why each frame was taken; `review` adds `gates` and the reviewer's answer as `review`. Reviewing an already reviewed render returns the recorded gates.

## Errors

The same as [`production`](./production.md), and when `shotId` is missing or names no shot, the plan is not approved (`render`, `review`), a `REVISION` shot is rendered without a source change, a blocked shot still waits, or `review` has no render of the current source.
