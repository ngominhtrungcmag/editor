/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Where the user's binaries are, and the environment they get. A Finder- or
// Dock-launched app inherits launchd's minimal PATH, so the login shell's is
// read once at start and put in front; Windows GUI apps already carry the
// user's PATH. Children never see Electron's own variables.

import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

import type { ChildProcess } from "node:child_process";
import type { UserInfo } from "node:os";

export type HostEnv = {
  /** Hydrated environment for children: login-shell PATH, no ELECTRON_* / NODE_OPTIONS. */
  env: Record<string, string>;
  /** Directories searched after PATH. */
  extraDirs: string[];
};

const SHELL_TIMEOUT_MS = 5000;
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const IS_WINDOWS = process.platform === "win32";

/** Variables the app's own process carries that a user's CLI must not inherit. */
function stripElectron(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key.startsWith("ELECTRON_") || key === "NODE_OPTIONS" || key === "ORIGINAL_XDG_CURRENT_DESKTOP") continue;
    out[key] = value;
  }
  return out;
}

function candidateShells(): string[] {
  const shells: string[] = [];
  const push = (shell: string | undefined) => {
    if (shell && !shells.includes(shell) && existsSync(shell)) shells.push(shell);
  };
  push(process.env.SHELL);
  try {
    push(userInfo().shell ?? undefined);
  } catch {
    // No passwd entry: the fallbacks below cover it.
  }
  push("/bin/zsh");
  push("/bin/bash");
  return shells;
}

/** The login shell's PATH, or null when no shell answered in time. */
function loginShellPath(shell: string, acpEnv?: Record<string, string>): Promise<string | null> {
  return new Promise((resolvePath) => {
    const child = execFile(
      shell,
      ["-ilc", acpEnv ? "command printf '__S__%s__E__' \"$PATH\"" : "printf __S__; printenv PATH; printf __E__"],
      {
        timeout: SHELL_TIMEOUT_MS,
        encoding: "utf8",
        env: acpEnv ?? process.env,
        windowsHide: true,
        ...(acpEnv && { cwd: "/", killSignal: "SIGKILL", maxBuffer: 64 * 1024 }),
      },
      (error, stdout) => {
        if (error) return resolvePath(null);
        const match = /__S__([\s\S]*?)__E__/.exec(stdout);
        const path = acpEnv ? match?.[1] : match?.[1]?.trim();
        resolvePath(path ? path : null);
      },
    );
    child.on("error", () => resolvePath(null));
  });
}

export function knownDirs(): string[] {
  const home = homedir();
  if (IS_WINDOWS) {
    const local = process.env.LOCALAPPDATA;
    const dirs = [
      process.env.APPDATA ? join(process.env.APPDATA, "npm") : null,
      local ? join(local, "Programs") : null,
      local ? join(local, "Programs", "OpenAI", "Codex", "bin") : null,
      join(home, ".local", "bin"),
      join(home, ".claude", "local"),
    ];
    return dirs.filter((dir): dir is string => !!dir);
  }
  return [join(home, ".local", "bin"), join(home, ".claude", "local"), join(home, ".opencode", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
}

/** Runs once at host start; probes await it. Never throws. */
export async function hydrateEnv(): Promise<HostEnv> {
  const env = stripElectron(process.env);
  if (!IS_WINDOWS) {
    for (const shell of candidateShells()) {
      const path = await loginShellPath(shell);
      if (path) {
        const current = env.PATH ?? "";
        const merged = [...path.split(delimiter), ...current.split(delimiter)].filter(Boolean);
        env.PATH = [...new Set(merged)].join(delimiter);
        break;
      }
    }
    if (!env.PATH) env.PATH = SYSTEM_PATH;
  }
  return { env, extraDirs: knownDirs() };
}

/** Discover ACP executables without inheriting the app environment or searching the project cwd. */
export async function hydrateAcpEnv(): Promise<HostEnv> {
  let account: UserInfo<string> | undefined;
  try {
    account = userInfo();
  } catch {
    // The system defaults also work without a passwd entry.
  }
  const home = account?.homedir;
  const env = { HOME: home && isAbsolute(home) ? home : "/", PATH: IS_WINDOWS ? "" : SYSTEM_PATH };
  let loginPath: string | null = null;
  if (!IS_WINDOWS) {
    const shells = ["/bin/zsh", "/bin/bash"];
    const preferred = account?.shell;
    const shell = preferred && shells.includes(preferred) && existsSync(preferred) ? preferred : shells.find(existsSync);
    if (shell) loginPath = await loginShellPath(shell, env);
  }
  const dirs = loginPath?.split(delimiter).filter((dir) => isAbsolute(dir) && !dir.includes("\0"));
  return { env: { ...env, PATH: dirs?.length ? [...new Set(dirs)].join(delimiter) : env.PATH }, extraDirs: [] };
}

/** The env without hydration: for tests and for a host that has not finished starting. */
export function inheritedEnv(): HostEnv {
  return { env: stripElectron(process.env), extraDirs: knownDirs() };
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!IS_WINDOWS) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * `which`, over the hydrated PATH and then the known install dirs. On Windows
 * the PATHEXT variants are tried, so `claude.cmd` and `codex.exe` are found.
 */
export function which(name: string, host: HostEnv): string | null {
  const dirs = [...(host.env.PATH ?? "").split(delimiter).filter(Boolean), ...host.extraDirs];
  const names = IS_WINDOWS
    ? [name, ...(host.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((ext) => name + ext.toLowerCase())]
    : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const path = join(dir, candidate);
      if (isExecutable(path)) return path;
    }
  }
  return null;
}

/**
 * Where a harness binary is: an explicit override (`DIFFUSION_CLAUDE_PATH`,
 * `DIFFUSION_CODEX_PATH`), else `which`.
 */
export function resolveBinary(name: "claude" | "codex" | "agy" | "opencode2" | "opencode" | "pi" | "antigravity", host: HostEnv): string | null {
  const override = host.env[`DIFFUSION_${name.toUpperCase()}_PATH`] ?? process.env[`DIFFUSION_${name.toUpperCase()}_PATH`];
  if (override && isExecutable(override)) return override;
  return which(name, host);
}

/**
 * An npm `.cmd` shim on Windows cannot be spawned by the Agent SDK (EINVAL);
 * followed to the `cli.js` it wraps, which the SDK runs with node. Anything
 * else — the native `claude.exe`, a POSIX path — is returned as is.
 */
export function resolveClaudeExecutable(path: string): string {
  if (!IS_WINDOWS || !/\.cmd$/i.test(path)) return path;
  const dir = dirname(path);
  const candidates = [
    join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js"),
    resolve(dir, "..", "lib", "node_modules", "@anthropic-ai", "claude-code", "cli.js"),
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  // A shim of another shape: read the target out of it.
  try {
    const shim = readFileSync(path, "utf8");
    const match = /"%dp0%\\([^"]+cli\.js)"/i.exec(shim) ?? /"%~dp0\\([^"]+cli\.js)"/i.exec(shim);
    if (match) {
      const target = resolve(dir, match[1]!);
      if (existsSync(target)) return target;
    }
  } catch {
    // Fall through: the SDK's own error will say what went wrong.
  }
  return path;
}

/** Whether spawning `path` needs `shell: true` (Windows `.cmd` / `.bat`). */
export function needsShell(path: string): boolean {
  return IS_WINDOWS && /\.(cmd|bat)$/i.test(path);
}

/** Quotes an argument for `shell: true` on Windows. Ours are constant; this keeps them so. */
export function quoteArg(arg: string): string {
  if (!IS_WINDOWS) return arg;
  return /^[\w./:=@\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`;
}

/**
 * Runs a binary once and returns stdout. Null when it could not run or said
 * nothing; what it printed otherwise, even on a non-zero exit — `claude auth
 * status` exits 1 while it reports being signed out.
 */
export function runOnce(path: string, args: string[], host: HostEnv, timeoutMs = 10_000): Promise<string | null> {
  return new Promise((resolveOutput) => {
    const child = execFile(
      needsShell(path) ? `"${path}"` : path,
      args.map(quoteArg),
      { timeout: timeoutMs, encoding: "utf8", env: host.env, windowsHide: true, shell: needsShell(path) },
      (error, stdout) => resolveOutput(error && !stdout.trim() ? null : stdout),
    );
    child.on("error", () => resolveOutput(null));
  });
}

/** The version in a `--version` line: "2.1.236 (Claude Code)" → "2.1.236". */
export function parseVersion(output: string | null): string | undefined {
  if (!output) return undefined;
  return /(\d+\.\d+\.\d+)/.exec(output)?.[1];
}

/** Semver-ish compare: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Review children run in their own POSIX process group. A stuck RPC must not delay cancellation. */
export function guardReviewChild(child: ChildProcess, signal?: AbortSignal): void {
  const stop = () => {
    if (IS_WINDOWS) void killTree(child);
    else if (child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ }
    }
  };
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  child.once("exit", () => {
    signal?.removeEventListener("abort", stop);
    if (!IS_WINDOWS) stop();
  });
}

/**
 * Ends a child and everything under it. POSIX: SIGTERM, then SIGKILL after
 * 2 s. Windows: `taskkill /T /F`, which is what reaches a tree started with
 * `shell: true`.
 */
export function killTree(child: ChildProcess, graceMs = 2000): Promise<void> {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return done();
    const finish = () => {
      clearTimeout(timer);
      done();
    };
    child.once("exit", finish);
    const timer = setTimeout(() => {
      try {
        if (IS_WINDOWS) return;
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      finish();
    }, graceMs);
    try {
      if (IS_WINDOWS) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", finish);
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      finish();
    }
  });
}
