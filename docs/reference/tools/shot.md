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

Unknown keys are refused. Approving a shot is a person's action in the app; no operation does it.

## Output

A JSON object. `render` and `review` add `images: Array<{ timecode: string; path: string }>`, the pictures written to disk; up to four also come inline.

## Errors

The same as [`production`](./production.md), and when `shotId` is missing or names no shot.
