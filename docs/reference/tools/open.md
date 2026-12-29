# open

Open a `.orbital` file or project folder in the running editor. Returns the project's id, display name, and folder. Run this once before tools that need an open project (capture, check, export, context, and library paths in media tools).

A project is open in one window at a time, and several can be open at once. Opening one while the current window has another opens a new window beside it. A session's calls run in the project it last opened, and fail when that project is no longer open. An MCP URL can name the project up front: `http://127.0.0.1:3274/mcp?project=<url-encoded folder>`. A session that names none uses the only project open, and gets an error listing the open folders when there are several.

Each CLI command is a session of its own. It works in the project given by `--project <dir>` or `$ORBITAL_PROJECT`, or else the open project its working directory is in.

| | |
| --- | --- |
| MCP tool | `open` |
| CLI | `orbital open [path] [options]` |

## Input

| Field | Type | CLI | Description |
| --- | --- | --- | --- |
| `dir` | `string`, required | `[path]` | absolute path of an existing `.orbital` file or a folder to open or create |
| — | | `-b, --background` | launch or keep the app in the background, without raising a window (CLI only) |

## What opening writes

`orbital open MyVideo/MyVideo.orbital` reads the version 2 document and resolves the entry relative to its directory. Opening a file requires a valid existing project. A version 1 shortcut still resolves `projectPath` relative to the shortcut and is preserved when its target is upgraded.

`orbital open MyVideo` can initialize a folder:

- a missing folder is created;
- a folder with no entry file (package.json `main`, or `index.tsx` and friends) gains an `index.tsx` holding an empty stage;
- the folder gains `MyVideo.orbital`, importing `projectId`, `displayName`, `main` and `diffusion` settings from the legacy package when available. After migration, edit `id`, `name`, `entry`, `assets` and `settings` in the document. Keep the id stable across renames.

TypeScript folders also get npm metadata where missing. JavaScript entries (`.js` or `.jsx`) can be opened without adding a package. The full scaffold (tsconfig, README, .gitignore) comes with a project created from the dashboard.

Every project whose window is out reopens when the app is launched again, the last used in front. One the user closed does not, nor one an agent opened that was never shown; a missing folder is skipped. All of them stay addressable by folder name or project id.

Keep the folder out of cloud-synced locations: iCloud Drive (including a synced Desktop or Documents), Dropbox, OneDrive, and Google Drive. Sync clients evict media to placeholders, upload half-written renders, and leave conflict copies. Open a local folder outside the synced tree instead.

## From a shell

`orbital open` launches Orbital Studio on macOS or surfaces the running instance, then calls the tool if you provide a path. With no path it only makes sure the app is up, printing nothing and exiting `0` once the app answers. Relative paths resolve against the shell's working directory. Use `--background` to launch or keep the app without raising a window.

Over MCP the app is already running, and `dir` must be absolute.


## Output

The opened project:

```ts
{
  id:   string;   // stable project identity from the document or draft
  name: string;   // display name (falls back to the folder name)
  dir:  string;   // absolute project folder, as opened
}
```

## Errors

- The path is not absolute (`The project folder must be an absolute path`).
- The file is missing or invalid, its entry is missing or outside the project, or the folder contains multiple version 2 documents.
- The legacy Electron CLI, `diffusion`, can launch the app on macOS or from its bundled Windows executable. On Linux or with a Windows workspace build, the app must already be running.
