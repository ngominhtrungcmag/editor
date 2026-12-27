import { app } from "electron";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

export type AcpInstallRequest = {
  id: string;
  name: string;
  version?: string;
  packageName: string;
  command: string;
  args?: string[];
};

export type InstalledAcpAgent = {
  id: string;
  name: string;
  version?: string;
  command: string;
  path: string;
};

type Manifest = Record<string, InstalledAcpAgent>;

function root(): string {
  return join(app.getPath("userData"), "acp-agents");
}

function manifestPath(): string {
  return join(root(), "installed.json");
}

async function readManifest(): Promise<Manifest> {
  try {
    return JSON.parse(await readFile(manifestPath(), "utf8")) as Manifest;
  } catch {
    return {};
  }
}

function validPackage(value: string): boolean {
  return /^(@[a-z0-9._~-]+\/)?[a-z0-9._~/-]+(?:@[a-z0-9._~^*-]+)?$/i.test(value);
}

function run(command: string, args: string[], cwd: string, onOutput: (message: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => onOutput(chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      onOutput(chunk.toString());
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${command} exited with code ${code ?? "unknown"}`));
    });
  });
}

export async function installedAcpAgents(): Promise<InstalledAcpAgent[]> {
  return Object.values(await readManifest());
}

export async function installAcpAgent(
  request: AcpInstallRequest,
  onProgress: (message: string) => void = () => {},
): Promise<InstalledAcpAgent> {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(request.id)) throw new Error("Invalid ACP agent id");
  if (!validPackage(request.packageName)) throw new Error("Invalid ACP package name");
  if (!/^[a-z0-9._-]+$/i.test(request.command)) throw new Error("Invalid ACP executable name");

  const dir = join(root(), request.id);
  await mkdir(dir, { recursive: true });
  onProgress(`Downloading ${request.name}…`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  await run(npm, ["install", "--no-package-lock", "--no-save", request.packageName], dir, onProgress);

  const executable = join(dir, "node_modules", ".bin", request.command);
  try {
    await access(executable, constants.X_OK);
  } catch {
    throw new Error(`The package installed but did not provide the expected executable: ${request.command}`);
  }
  const installed: InstalledAcpAgent = {
    id: request.id,
    name: request.name,
    version: request.version,
    command: request.command,
    path: executable,
  };
  const manifest = await readManifest();
  manifest[request.id] = installed;
  await writeFile(manifestPath(), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  onProgress(`${request.name} is ready.`);
  return installed;
}
