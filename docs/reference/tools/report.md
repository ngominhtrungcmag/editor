# report

Report a bug in Orbital Studio or its tools. Tauri 2 files a public GitHub issue with the supplied text, app version, and platform, then returns its URL.

| | |
| --- | --- |
| MCP tool | `report` |
| CLI | `orbital report <title> [options]` |
| CLI aliases | `orbital issue` |

## Input

| Field | Type | CLI | Description |
| --- | --- | --- | --- |
| `title` | `string`, required | `<title>` | one-line summary of the problem |
| `body` | `string` | `-b, --body <text>` | what happened and what you expected, in Markdown |
| `commands` | `string[]` | `-c, --commands <cmd...>` | the commands or tool calls that reproduce it, in order |
| `logs` | `integer` | `--logs <n>` | omit or set to 0 on Tauri 2 |

The issue is submitted immediately, so review the text for private information before running the command. Filing requires an installed, authenticated [`gh`](https://cli.github.com) CLI. No project needs to be open.

This is for defects in the tooling, not for problems inside a project: a composition that looks wrong or a node in the wrong place are editing problems, not reported here.

## Output

One JSON object:

```ts
{
  url: string  // the created GitHub issue
}
```

## Issue layout

The title is the issue title; the body is assembled from the fields and the diagnostics:

````md
<body>

## Repro

```sh
orbital capture intro
```

## Environment

| | |
| --- | --- |
| app | 0.204.1 |
| platform | darwin 25.5.0 (arm64) |
| desktop | Tauri 2 |
````

`commands` are rendered as a shell block under `## Repro`, in the order given. From a shell, `-c` is repeatable (`-c "orbital context" -c "orbital capture intro"`).

## Legacy Electron

The legacy `diffusion report` command files on [diffusionstudio/editor](https://github.com/diffusionstudio/editor/issues) and includes the Electron version and up to 50 recent app log entries by default. Those entries can contain project names, file paths, and prompt text. Use `--logs 0` or review the entries returned by [`logs`](./logs.md) before filing.

## Errors

On Tauri 2, the title must fit on one line within 256 bytes, and the assembled issue body must fit within 16 KiB. A nonzero `logs` value, missing `gh`, or failure to confirm issue creation also fails the command.
