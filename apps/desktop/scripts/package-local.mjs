import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, renameSync, writeFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = resolve(desktopDir, "../..");
const electronApp = join(repoDir, "node_modules/electron/dist/Electron.app");
const outDir = join(desktopDir, "out");
const packageVersion = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8")).version;
const channel = process.env.ORBITAL_CHANNEL === "stable" ? "stable" : "beta";
const productName = channel === "stable" ? "Orbital Studio" : "Orbital Studio Beta";
const bundleId = channel === "stable" ? "studio.diffusion.editor" : "studio.diffusion.editor.beta";
const requestedVersion = process.env.ORBITAL_VERSION ?? packageVersion;
const appVersion = channel === "stable" ? requestedVersion.replace(/-.+$/, "")
  : requestedVersion.includes("-") ? requestedVersion : `${requestedVersion}-beta.0`;
const appDir = join(outDir, `${productName}-${process.platform}-${process.arch}`, `${productName}.app`);

function requirePath(path, label) {
  if (!existsSync(path)) throw new Error(`Missing ${label}: ${path}`);
}

function copyRequired(source, target, label) {
  requirePath(source, label);
  cpSync(source, target, { recursive: true, force: true, verbatimSymlinks: true });
}

if (process.platform !== "darwin") {
  throw new Error("package-local.mjs currently supports macOS only. Use package:forge for other platforms.");
}

requirePath(electronApp, "installed Electron.app");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(dirname(appDir), { recursive: true });
// macOS signing expects the versioned framework layout, including Current.
execFileSync("/bin/cp", ["-R", "-P", electronApp, appDir], { stdio: "inherit" });

const bundlePrefix = realpathSync(appDir) + sep;
function assertInternalSymlinks(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) {
      if (readlinkSync(path).startsWith("/") || !realpathSync(path).startsWith(bundlePrefix)) {
        throw new Error(`Packaged bundle contains non-portable symlink: ${path}`);
      }
    } else if (entry.isDirectory()) {
      assertInternalSymlinks(path);
    }
  }
}

const contentsDir = join(appDir, "Contents");
const macOsDir = join(contentsDir, "MacOS");
const resourcesDir = join(contentsDir, "Resources");
const electronExecutable = join(macOsDir, "Electron");
const appExecutable = join(macOsDir, productName);
renameSync(electronExecutable, appExecutable);

const plistPath = join(contentsDir, "Info.plist");
let plist = readFileSync(plistPath, "utf8");
plist = plist.replace(/(<key>CFBundleExecutable<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${productName}$2`);
plist = plist.replace(/(<key>CFBundleName<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${productName}$2`);
plist = plist.replace(/(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${productName}$2`);
plist = plist.replace(/(<key>CFBundleIdentifier<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${bundleId}$2`);
plist = plist.replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${appVersion}$2`);
plist = plist.replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${appVersion}$2`);
// The local packager does not run electron-forge's protocol wiring. Declare
// the channel-specific URL scheme explicitly so deep links work in the bundle
// produced by `package:beta` and `package:stable` as well.
const protocol = channel === "stable" ? "diffusion" : "diffusion-beta";
if (!plist.includes("<key>CFBundleURLTypes</key>")) {
  const urlTypes = [
    "\t<key>CFBundleURLTypes</key>",
    "\t<array>",
    "\t\t<dict>",
    "\t\t\t<key>CFBundleURLName</key>",
    `\t\t\t<string>${bundleId}</string>`,
    "\t\t\t<key>CFBundleURLSchemes</key>",
    "\t\t\t<array>",
    `\t\t\t\t<string>${protocol}</string>`,
    "\t\t\t</array>",
    "\t\t</dict>",
    "\t</array>",
  ].join("\n");
  plist = plist.replace(/\n<\/dict>\s*<\/plist>\s*$/, `\n${urlTypes}\n</dict>\n</plist>\n`);
}

// Electron's own packager renames the helper applications together with the
// top-level executable. Keep the local package identical so Activity Monitor,
// crash reports, and launch services identify the renderer as Orbital Studio
// instead of the template name "Electron Helper".
const helperBundleId = `${bundleId}.helper`;
const helperSpecs = [
  { source: "Electron Helper.app", suffix: "Helper", id: helperBundleId },
  { source: "Electron Helper (Renderer).app", suffix: "Helper (Renderer)", id: helperBundleId },
  { source: "Electron Helper (Plugin).app", suffix: "Helper (Plugin)", id: helperBundleId },
  { source: "Electron Helper (GPU).app", suffix: "Helper (GPU)", id: helperBundleId },
  { source: "Electron Helper EH.app", suffix: "Helper EH", id: `${helperBundleId}.eh` },
  { source: "Electron Helper NP.app", suffix: "Helper NP", id: `${helperBundleId}.np` },
];
const frameworksDir = join(contentsDir, "Frameworks");

function setPlistString(source, key, value) {
  const escaped = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const entry = new RegExp(`(<key>${key}<\\/key>\\s*<string>)[^<]*(<\\/string>)`);
  if (entry.test(source)) return source.replace(entry, `$1${escaped}$2`);
  const rootClose = /\n<\/dict>\s*<\/plist>\s*$/;
  if (!rootClose.test(source)) throw new Error(`Could not update helper plist key ${key}`);
  return source.replace(rootClose, `\n\t<key>${key}</key>\n\t<string>${escaped}</string>\n</dict>\n</plist>`);
}

for (const helper of helperSpecs) {
  const sourceApp = join(frameworksDir, helper.source);
  if (!existsSync(sourceApp)) continue;
  const oldBase = helper.source.slice(0, -4);
  const newBase = `${productName} ${helper.suffix}`;
  const targetApp = join(frameworksDir, `${newBase}.app`);
  renameSync(sourceApp, targetApp);

  const oldExecutable = join(targetApp, "Contents", "MacOS", oldBase);
  const newExecutable = join(targetApp, "Contents", "MacOS", newBase);
  if (existsSync(oldExecutable)) renameSync(oldExecutable, newExecutable);

  const helperPlistPath = join(targetApp, "Contents", "Info.plist");
  let helperPlist = readFileSync(helperPlistPath, "utf8");
  helperPlist = setPlistString(helperPlist, "CFBundleExecutable", newBase);
  helperPlist = setPlistString(helperPlist, "CFBundleName", newBase);
  helperPlist = setPlistString(helperPlist, "CFBundleDisplayName", newBase);
  helperPlist = setPlistString(helperPlist, "CFBundleIdentifier", helper.id);
  writeFileSync(helperPlistPath, helperPlist);
}

const appResources = join(resourcesDir, "app");
mkdirSync(appResources, { recursive: true });
if (channel === "beta") writeFileSync(join(resourcesDir, "local-beta"), "");
copyRequired(join(desktopDir, "package.json"), join(appResources, "package.json"), "desktop package.json");
// Electron reads app.getVersion() from the packaged app manifest. Keep it in
// sync with the channel-specific version written to Info.plist so a stable
// bundle cannot be identified as beta at runtime.
const appPackagePath = join(appResources, "package.json");
const appPackage = JSON.parse(readFileSync(appPackagePath, "utf8"));
appPackage.version = appVersion;
writeFileSync(appPackagePath, `${JSON.stringify(appPackage, null, 2)}\n`);
copyRequired(join(desktopDir, "dist"), join(appResources, "dist"), "desktop dist");
copyRequired(join(desktopDir, "web"), join(appResources, "web"), "desktop web bundle");
copyRequired(join(desktopDir, "assets"), join(appResources, "assets"), "desktop assets");

// Use a channel-specific icon resource name. Reusing Electron's default
// `electron.icns` makes macOS Launch Services more likely to retain a stale
// icon after a local Beta bundle is replaced in /Applications.
const iconResource = channel === "stable" ? "orbital-studio.icns" : "orbital-studio-beta.icns";
copyRequired(join(desktopDir, "assets", channel === "stable" ? "icon.icns" : "icon-beta.icns"), join(resourcesDir, iconResource), `${productName} macOS icon`);
plist = plist.replace(/(<key>CFBundleIconFile<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${iconResource}$2`);
writeFileSync(plistPath, plist);
const projectTypes = JSON.parse(readFileSync(join(desktopDir, "assets", "project-types.json"), "utf8"));
for (const docType of projectTypes.CFBundleDocumentTypes ?? []) {
  docType.CFBundleTypeIconFile = iconResource;
}
for (const uti of projectTypes.UTExportedTypeDeclarations ?? []) {
  uti.UTTypeIconFile = iconResource;
}
for (const [key, value] of Object.entries(projectTypes)) {
  execFileSync("/usr/bin/plutil", ["-replace", key, "-json", JSON.stringify(value), plistPath]);
}

for (const resource of ["cli", "runtime", "docs"]) {
  copyRequired(join(desktopDir, resource), join(resourcesDir, resource), `staged ${resource}`);
}
if (existsSync(join(desktopDir, "dist", "tools"))) {
  copyRequired(join(desktopDir, "dist", "tools"), join(resourcesDir, "tools"), "local ASR helper");
}

assertInternalSymlinks(appDir);
console.log(JSON.stringify({ packagedPath: appDir, platform: process.platform, arch: process.arch }, null, 2));
