# outline

What plays when, as a short indented text: each node's kind, name, seconds, text or caption lines, and the source file and id it comes from. Read it instead of the project's source to find your way around a video, then open only the file a line names.

| | |
| --- | --- |
| MCP tool | `outline` |
| CLI | `orbital outline [id] [--depth <n>] [--start <time>] [--end <time>]` |

## Input

| Field | Type | CLI | Description |
| --- | --- | --- | --- |
| `id` | `string` | `[id]` | a scene or a node in it; omit it to list the project's scenes |
| `depth` | `integer`, 1-12 | `--depth <n>` | levels to show below the id (default: 3) |
| `start` | `number \| string`, seconds, frames ("45f") or "MM:SS" | `-s, --start <time>` | leave out what ends before this time (default: the beginning) |
| `end` | same as `start` | `-e, --end <time>` | leave out what starts after this time (default: the end) |

## Output

```ts
{ outline: string; truncated: boolean }
```

```
scene "Main" [0..10] <index.tsx:main>
  group "Intro" [0..3] <Episode.tsx:shot>
    text "Vì sao bầu trời xanh?" [0.4..3] <scenes/s01.tsx:title>
    shape [0..3] <fx.tsx:dust>
    … 39 more like it
  group "Proof" [3..10] (+24 inside)
```

Times are seconds from the start of the scene's workarea, the clock `capture` uses. `(+24 inside)` counts what `depth` left out. A node with no `<source>` shares the one of the sibling above it. To see one stretch in detail, pass `start` and `end` with a larger `depth`. Identical items of a loop are folded into one line. Captions list their lines with start times. At most 200 lines are returned; `truncated` says when some were cut.

## Errors

Fails when no project is open, or the id is unknown, ambiguous or not a node.
