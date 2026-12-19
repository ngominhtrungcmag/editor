# open

Open a folder as a project in the running app, creating the project files if the folder is not one yet, and show it in the editor. Returns the project's id, display name, and folder. Run this once before tools that need an open project (capture, check, export, context, and library paths in media tools).

| | |
| --- | --- |
| MCP tool | `open` |
| CLI | `orbital open [path] [options]` |

## Input

| Field | Type | CLI | Description |
| --- | --- | --- | --- |
| `dir` | `string`, required | `[path]` | absolute path of the project folder to open or create |
| — | | `-b, --background` | launch or keep the app in the background, without raising a window (CLI only) |

## What opening writes

The folder may live anywhere on disk, and does not have to be a project yet. Opening is what makes it one, writing as little as that takes:

- a missing folder is created;
- a folder with no entry file (package.json `main`, or `index.tsx` and friends) gains an `index.tsx` holding an empty stage;
- a folder with no project record gains one in `package.json`. The app uses `projectId`, `displayName`, and `main` to identify and open the project. An existing record keeps its fields.

Nothing else is written — no tsconfig, README, or .gitignore. Those come with a project created from the app's dashboard; a folder opened from anywhere on disk stays the user's. A folder that is already a project is opened untouched, wherever it lives. A JavaScript project (an entry ending in `.js` or `.jsx`) is left entirely alone, record included.

The app remembers the folder, so the project reopens across app relaunches and stays addressable by folder name or project id.

Keep the folder out of cloud-synced locations: iCloud Drive (including a synced Desktop or Documents), Dropbox, OneDrive, and Google Drive. Sync clients evict media to placeholders, upload half-written renders, and leave conflict copies. Open a local folder outside the synced tree instead.

## From a shell

`orbital open` launches Orbital Studio on macOS or surfaces the running instance, then calls the tool if you provide a path. With no path it only makes sure the app is up, printing nothing and exiting `0` once the app answers. Relative paths resolve against the shell's working directory. Use `--background` to launch or keep the app without raising a window.

Over MCP the app is already running, since that is what the connection is to; the tool only opens the folder, and `dir` must be absolute.

On Tauri 2, opening a folder may prompt you to approve project access.

## Output

The opened project:

```ts
{
  id:   string;   // package.json `projectId`; "" only for a JavaScript project, which gets no record
  name: string;   // display name (falls back to the folder name)
  dir:  string;   // absolute project folder, as opened
}
```

## Errors

- The path is not absolute (`The project folder must be an absolute path`).
- The path exists but is not a folder.
- The legacy Electron CLI, `diffusion`, can launch the app on macOS or from its bundled Windows executable. On Linux or with a Windows workspace build, the app must already be running.
