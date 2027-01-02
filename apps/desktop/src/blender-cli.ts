import { existsSync } from "node:fs";
import { join } from "node:path";

import { stagedScript } from "./cli-windows";

export type BlenderCli = { executable: string; args: string[]; env?: NodeJS.ProcessEnv };

/** Run the staged JS entry under Electron's Node mode; no batch shell is needed. */
export function blenderCli(
  { packaged, appPath, execPath }: { packaged: boolean; appPath: string; execPath: string },
  platform = process.platform,
  exists = existsSync,
): BlenderCli | null {
  const devScript = join(appPath, "..", "cli", "dist", "index.js");
  const script = packaged && platform === "win32" ? stagedScript(execPath) : !packaged ? devScript : null;
  return script && exists(script) ? { executable: execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1" } } : null;
}
