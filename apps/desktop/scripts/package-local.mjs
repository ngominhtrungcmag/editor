import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, renameSync, writeFileSync, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = resolve(desktopDir, "../..");
const electronApp = join(repoDir, "node_modules/electron/dist/Electron.app");
const outDir = join(desktopDir, "out");
const appDir = join(outDir, `Orbital Studio-${process.platform}-${process.arch}`, "Orbital Studio.app");
const appVersion = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8")).version;

function requirePath(path, label) {
  if (!existsSync(path)) throw new Error(`Missing ${label}: ${path}`);
}

function copyRequired(source, target, label) {
  requirePath(source, label);
  cpSync(source, target, { recursive: true, force: true });
}

if (process.platform !== "darwin") {
  throw new Error("package-local.mjs currently supports macOS only. Use package:forge for other platforms.");
}

requirePath(electronApp, "installed Electron.app");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(dirname(appDir), { recursive: true });
// Electron's macOS bundle contains framework symlinks. Dereference them so a
// package never points back to this checkout's node_modules.
execFileSync("/bin/cp", ["-R", "-L", electronApp, appDir], { stdio: "inherit" });

function assertNoAbsoluteSymlinks(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(path);
      if (target.startsWith("/")) throw new Error(`Packaged bundle contains absolute symlink: ${path}`);
      continue;
    }
    if (stat.isDirectory()) assertNoAbsoluteSymlinks(path);
  }
}

assertNoAbsoluteSymlinks(appDir);

const contentsDir = join(appDir, "Contents");
const macOsDir = join(contentsDir, "MacOS");
const resourcesDir = join(contentsDir, "Resources");
const electronExecutable = join(macOsDir, "Electron");
const appExecutable = join(macOsDir, "Orbital Studio");
renameSync(electronExecutable, appExecutable);

const plistPath = join(contentsDir, "Info.plist");
let plist = readFileSync(plistPath, "utf8");
plist = plist.replace(/(<key>CFBundleExecutable<\/key>\s*<string>)[^<]+(<\/string>)/, "$1Orbital Studio$2");
plist = plist.replace(/(<key>CFBundleName<\/key>\s*<string>)[^<]+(<\/string>)/, "$1Orbital Studio$2");
plist = plist.replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]+(<\/string>)/, "$1studio.diffusion.editor$2");
plist = plist.replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${appVersion}$2`);
plist = plist.replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${appVersion}$2`);
writeFileSync(plistPath, plist);

const appResources = join(resourcesDir, "app");
mkdirSync(appResources, { recursive: true });
copyRequired(join(desktopDir, "package.json"), join(appResources, "package.json"), "desktop package.json");
copyRequired(join(desktopDir, "dist"), join(appResources, "dist"), "desktop dist");
copyRequired(join(desktopDir, "web"), join(appResources, "web"), "desktop web bundle");
copyRequired(join(desktopDir, "assets"), join(appResources, "assets"), "desktop assets");

for (const resource of ["cli", "runtime", "docs"]) {
  copyRequired(join(desktopDir, resource), join(resourcesDir, resource), `staged ${resource}`);
}

console.log(JSON.stringify({ packagedPath: appDir, platform: process.platform, arch: process.arch }, null, 2));
