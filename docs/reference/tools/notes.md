# notes

Notes that every agent and subagent on a project shares. One agent reads a large file once and saves a digest; the others read the digest. Notes last between sessions.

| | |
| --- | --- |
| MCP tool | `notes` |
| CLI | none |

## Input

| Field | Type | Description |
| --- | --- | --- |
| `operation` | `"find" \| "save" \| "remove"`, required | what to do |
| `dir` | `string`, required | absolute path of your project folder |
| `query` | `string` | find: words to look for in keys and notes, best match first; omit it to list the newest keys without their text |
| `limit` | `integer`, 1-50 | find: most notes to return (default: 5, or 50 for a listing) |
| `key` | `string` | save, remove: the note's name; saving an existing key replaces it |
| `text` | `string` | save: the note, up to 4000 characters |
| `files` | `string[]`, up to 20 | save: the files it was drawn from, absolute or relative to `dir` |

## Scope and staleness

Notes belong to the git repository around `dir`, so agents in separate worktrees share them; outside git they belong to the folder. `save` records a hash of each file. `find` hashes them again in your own checkout and lists those that differ or are gone in `stale`: reread those before trusting the note. A note saved without `files` never goes stale.

Notes are stored unencrypted in the app's profile (`agent-notes.sqlite`), so Beta and Stable keep separate ones. Never save secrets.

## Output

```ts
{ notes: Array<{ key: string; text?: string; files: string[]; stale: string[]; updatedAt: string }> }
```

## Errors

Fails when `dir` is not a folder, a file in `files` does not exist, `save` lacks `key` or `text`, or `remove` names a note that does not exist.
