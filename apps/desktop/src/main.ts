/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { app, BrowserWindow, dialog, nativeImage, net, powerMonitor, safeStorage, session, shell } from "electron";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync, mkdirSync } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { totalmem } from "node:os";
import type { IpcMainEvent, WebContents } from "electron";
import type { FileHandle } from "node:fs/promises";
import type { IUpdateInfo } from "update-electron-app";
import { makeUserNotifier, updateElectronApp } from "update-electron-app";
import { tempPathFor } from "./atomic";
import { externalUrl } from "./external-url";
import { instructions } from "./dapi/docs";
import { NoteStore } from "./dapi/notes";
import { DapiServer } from "./dapi/server";
import { registerProductionIpc } from "./production/ipc";
import { ProductionEngine } from "./production/engine";
import { createReviewer } from "./production/reviewer";
import { ProductionStore } from "./production/store";
import { ProductionSettings, registerProductionSettingsIpc } from "./production/settings";
import { agentChatEndpoint, configureAgentChat, deleteProjectChats, stopAgentChat } from "./agent-chat";
import { cliStatus, installCli, refreshCliShim, uninstallCli } from "./cli-install";
import { applyMcp, dapiBinary, healMcpRegistrations, mcpStatus } from "./mcp-install";
import { configureAnalytics, countCanvasEdits, startAnalytics, track } from "./analytics";
import { setupAppMenu } from "./menu";
import { attachContextMenu } from "./context-menu";
import { clipboardPaths } from "./clipboard";
import { credentialVault } from "./credentials";
import { registerCredentialIpc } from "./credentials/ipc";
import { OAuthTokenVault } from "./credentials/oauth-vault";
import { createOfflineSyncQueue } from "./sync/offline-queue";
import { registerSyncAndAuthIpc } from "./sync/ipc";
import { AiSourceStore, registerAiSourceIpc } from "./ai-source";
import { createByokGateway } from "./ai-providers";
import { FalRecovery } from "./ai-providers/fal-recovery";
import { AppleAi, registerAppleAiIpc } from "./apple-ai";
import { LocalSpeechService, isTinyAsrModel, registerLocalAsrIpc } from "./local-asr";
import { LOCAL_ASR_MODEL_CATALOG, LocalAsrModelManager, registerLocalAsrModelIpc } from "./local-asr-models";
import { registerByokIpc } from "./ai-providers/ipc";
import { installedEditors, openInEditor } from "./editors";
import { installAcpAgent, installedAcpAgents } from "./acp-installer";
import { AppTray } from "./tray";
import { WindowHost } from "./window-host";
import { WindowState } from "./window-state";
import { QuitGuard } from "./quit";
import { handleSquirrelEvent } from "./squirrel";
import { mainBridge } from "./main-manager";
import { MAIN_CHANNELS } from "./main-channels";
import type { DeepLinkChannel, MediaResources, MemoryStatus } from "./main-channels";
import {
  compileProject,
  nameElements,
  createProject,
  deleteProject,
  duplicateProject,
  getProject,
  askAboutMissingProject,
  findMovedProject,
  initProject,
  pickFolder,
  pickProjectFile,
  openProjectFile,
  pickSaveLocation,
  renameProject,
  resolveProject,
  saveProject,
  moveProject,
  unwatchAll,
  listEntries,
  realPathEntry,
  noteContent,
  noteRenamed,
  readConfig,
  readManifest,
  removeEntry,
  statEntry,
  unwatchProject,
  watchProject,
  writeConfig,
  writeManifest,
  writeProject,
} from "./projects";
import { isProjectFile, projectFileFromArgv } from "./project-file";
import { OpenProjects, projectFolderAround, projectFolderIn } from "./open-projects";
import { LOG_MESSAGE_MAX } from "@orbital/dapi";
import { createConsoleMirror } from "./console-mirror";
import type { ByokImportedFile, ProductionCompareResult, ProductionFramesResult, ProductionVideoFramesResult } from "@orbital/dapi";
import { channelFromVersion, mcpPortForChannel, protocolForChannel } from "./channel";
import { startMemoryMonitor, type MemoryMonitor } from "./memory-monitor";
import { gpuFallbackArgs, isUnexpectedChildProcessExit } from "./gpu-recovery";
import { checkBlender, installBlenderPackages, installBlenderSkill } from "./blender-setup";
import { BlenderFilms } from "./blender-films";
import { blenderCli } from "./blender-cli";

const DEV_URL = "http://localhost:5173";
const PACKAGED_ENTRY = join(app.getAppPath(), "web", "index.html");
const WINDOW_IDLE_MS = 60_000;
const MACOS_CORNER_RADIUS = 18;
// The tint is `--sidebar` in each theme: the page is transparent over it.
const MACOS_BACKDROP_BLUR = 80;
const MACOS_BACKDROP_ALPHA = 0.9;
const MACOS_BACKDROP_GREY = { dark: 0.07, light: 0.97 };

const blenderFilms = new BlenderFilms(() => blenderCli({ packaged: app.isPackaged, appPath: app.getAppPath(), execPath: process.execPath })
  ?? (process.platform !== "win32" ? dapiBinary() : null));

// Window Controls Overlay on Windows: as tall as the renderer's `h-10` drag
// strip, coloured like the sidebar it sits on (`--sidebar`), with symbols in
// `--muted-foreground` like the other title bar icons. The dark value is that
// token flattened onto the sidebar, since the overlay takes opaque colours.
const WINDOWS_OVERLAY_HEIGHT = 40;
const WINDOWS_OVERLAY_COLORS = {
  dark: { color: "#121212", symbolColor: "#a1a1a1" },
  light: { color: "#f7f7f7", symbolColor: "#616161" },
};

// A Squirrel.Windows install/update/uninstall launch: housekeeping only, the
// app quits on its own. Decided first so nothing below starts a service or
// checks for updates on a launch that is about to end.
const squirrelLaunch = handleSquirrelEvent();

const channel = channelFromVersion(app.getVersion());
const isBeta = channel === "beta";
const AUTH_PROTOCOL = protocolForChannel(channel);
const productName = isBeta ? "Orbital Studio Beta" : "Orbital Studio";
app.setName(productName);
// Stable and beta must never share credentials, settings, updater state, or
// project indexes. Tests and packaged smoke runs may still override this path.
const defaultUserDataName = isBeta ? "Orbital Studio Beta" : "Orbital Studio";
const userData = process.env.ORBITAL_USER_DATA_DIR ?? join(app.getPath("appData"), defaultUserDataName);
mkdirSync(userData, { recursive: true });
app.setPath("userData", userData);
app.commandLine.appendSwitch("enable-blink-features", "CanvasDrawElement");
app.commandLine.appendSwitch("enable-features", "SharedArrayBuffer");

let setNativeCornerRadius: ((handle: Buffer, radius: number) => void) | null = null;
let setNativeBackdrop:
  | ((handle: Buffer, blur: number, r: number, g: number, b: number, a: number) => void)
  | null = null;

if (process.platform === "darwin") {
  ({ setCornerRadius: setNativeCornerRadius, setBackdrop: setNativeBackdrop } = require(
    join(app.getAppPath(), "dist", "corner_radius.node"),
  ));
}

function applyCornerRadius(window: BrowserWindow, radius: number) {
  if (!setNativeCornerRadius || window.isDestroyed()) return;
  setNativeCornerRadius(window.getNativeWindowHandle(), radius);
}

const colorModes = new WeakMap<BrowserWindow, "dark" | "light">();

function applyBackdrop(window: BrowserWindow) {
  if (!setNativeBackdrop || window.isDestroyed()) return;
  const grey = MACOS_BACKDROP_GREY[colorModes.get(window) ?? "dark"];
  setNativeBackdrop(window.getNativeWindowHandle(), MACOS_BACKDROP_BLUR, grey, grey, grey, MACOS_BACKDROP_ALPHA);
}

function setColorMode(window: BrowserWindow | null, mode: "dark" | "light") {
  if (!window) return;
  colorModes.set(window, mode);
  if (process.platform === "darwin") return applyBackdrop(window);
  window.setTitleBarOverlay({ ...WINDOWS_OVERLAY_COLORS[mode], height: WINDOWS_OVERLAY_HEIGHT });
}

// A downloaded update is offered while the user has the window out; one that
// lands while the app runs in the background waits for the next show, since
// the app rarely quits on its own to apply it.
const notifyUser = makeUserNotifier();
let pendingUpdate: IUpdateInfo | null = null;

function offerUpdate() {
  if (!pendingUpdate || !windows.visible()) return;
  const info = pendingUpdate;
  pendingUpdate = null;
  notifyUser(info);
}

// Local Beta packages have no published update feed.
if (app.isPackaged && !squirrelLaunch && !(isBeta && existsSync(join(process.resourcesPath, "local-beta")))) {
  updateElectronApp({
    repo: "ngominhtrungcmag/editor",
    onNotifyUser: function (info) {
      pendingUpdate = info;
      offerUpdate();
    },
  });
}

const openWrites = new Map<string, { handle: FileHandle; path: string; temp: string; reserved: boolean }>();

const openProjects = new OpenProjects();
// The projects in the tray, including those without a live editor.
const windowState = new WindowState(join(app.getPath("userData"), "open-projects.json"));
let memoryMonitor: MemoryMonitor | null = null;
let memoryStatus: MemoryStatus | null = null;
let thermalPressure = false;
let quitGuard: QuitGuard;
let startupPainted = false;
let gpuFallbackStarted = process.argv.includes("--gpu-fallback") || process.argv.includes("--disable-gpu");

function mediaResources(windowCount = windows.all().length): MediaResources {
  return { totalMemory: totalmem(), memoryPressure: memoryStatus !== null, thermalPressure, windowCount };
}

function emitMediaResources(): void {
  const live = windows.all();
  const resources = mediaResources(live.length);
  for (const window of live) mainBridge.emit(window, MAIN_CHANNELS.MEDIA_RESOURCES_CHANGED, resources);
}

/**
 * A GPU process failure can kill the renderer before ready-to-show, leaving
 * macOS displaying only the HTML boot splash. Retry once with Chromium's
 * software compositor; healthy launches never take this path.
 */
function restartWithoutGpu(): boolean {
  if (startupPainted || gpuFallbackStarted || !windows.current()) return false;
  const args = gpuFallbackArgs(process.argv.slice(1));
  if (!args) return false;
  gpuFallbackStarted = true;
  console.error("[startup] GPU renderer failed; relaunching with --disable-gpu");
  app.relaunch({ args });
  app.exit(0);
  return true;
}

app.on("child-process-gone", (_event, details) => {
  if (details.type === "GPU" && isUnexpectedChildProcessExit(details.reason)) restartWithoutGpu();
});

const windows = new WindowHost({
  create: createWindow,
  idleMs: WINDOW_IDLE_MS,
  prepareToUnload: (window) => quitGuard.flush(window, true),
  onWindowCountChange: emitMediaResources,
  onChange: () => {
    tray.refresh();
    offerUpdate();
  },
  onClose: (window) => {
    const dir = openProjects.dirOf(window);
    if (dir) windowState.forget(dir);
  },
  onOut: rememberProject,
});

const tray = new AppTray({
  beta: isBeta,
  visible: () => windows.visible(),
  active: () => windows.active(),
  projects: () => windowState.list(),
  memoryWarning: () => memoryStatus && ({
    label: memoryStatus.kind === "system" ? "System memory is low" : "High Orbital memory use",
    release: () => { void windows.releaseIdle(); },
  }),
  showProject: (dir) => void reopenTrayProject(dir),
  forgetProject: forgetTrayProject,
  show: () => void showApp(),
  hide: () => windows.hide(),
});

// Hidden agent sessions do not change which editor the user last focused.
const isOut = (window: BrowserWindow): boolean => window.isVisible() || window.isMinimized();

/** Updates the tray order when the user brings an editor to the front. */
function rememberProject(window: BrowserWindow): void {
  const dir = openProjects.dirOf(window);
  if (!dir || !isOut(window)) return;
  const changed = window.isFocused() ? windowState.remember(dir) : windowState.ensure(dir);
  if (changed) tray.refresh();
}

/** Reuses a live editor or loads just the selected project. */
async function showRememberedProject(dir: string): Promise<boolean> {
  let window = openProjects.windowOf(dir);
  if (!window) {
    const project = await getProject(dir, true);
    // An agent or another tray click may have claimed it during the read.
    window = openProjects.windowOf(dir);
    if (!window) {
      if (!project) return false;
      window = windows.open(`/projects/${encodeURIComponent(project.id || project.name)}`);
      openProjects.claim(window, project.dir);
    }
  }
  await windows.show(window);
  return true;
}

function forgetTrayProject(dir: string): void {
  if (windowState.forget(dir)) tray.refresh();
}

async function reopenTrayProject(dir: string): Promise<void> {
  try {
    if (await showRememberedProject(dir)) return;
  } catch (error) {
    console.warn("[windows] Could not reopen project:", error);
  }

  const { response } = await dialog.showMessageBox({
    type: "warning",
    message: "Could not reopen the project",
    detail: `Check that the project folder is available:\n${dir}`,
    buttons: ["Keep Project", "Forget Project"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) forgetTrayProject(dir);
}

let showingApp: Promise<void> | null = null;

function showApp(): Promise<void> {
  showingApp ??= Promise.resolve().then(async () => {
    if (windows.visible()) return windows.show();
    for (const dir of windowState.list().reverse()) {
      if (await showRememberedProject(dir).catch((error) => {
        console.warn("[windows] Could not reopen project:", error);
        return false;
      })) return;
    }
    await windows.show();
  }).finally(() => { showingApp = null; });
  return showingApp;
}

// Deep links that arrived before the renderer could take them, keyed by the
// channel they belong to so auth and checkout never drain each other's link.
const pendingDeepLinks = new Map<DeepLinkChannel, string>();
let pendingProjectFile: string | null = null;
const pendingProjectFiles = new WeakMap<BrowserWindow, string>();

// Renderer console mirror, served to the CLI via LOGS_GET. Lives in main so
// it survives reloads and captures everything the devtools console shows
// (page logs, worker logs, uncaught errors) without touching the web bundle.
const { entries: logBuffer, pushLog } = createConsoleMirror(LOG_MESSAGE_MAX);

// The docs the MCP instructions point agents at: staged into the bundle by
// scripts/stage-docs.mjs (Contents/Resources/docs) when packaged; the repo's
// own `docs/` in development, so edits show up without a staging step. Null
// when neither exists.
function docsDir(): string | null {
  const dir = app.isPackaged ? join(process.resourcesPath, "docs") : join(app.getAppPath(), "..", "..", "docs");
  return existsSync(dir) ? dir : null;
}

// BYOK jobs, for the editor UI and for agents on the private socket. Finished
// files are imported by the renderer, into the project the job was bound to.
const appleAi = new AppleAi({ helper: app.isPackaged ? join(process.resourcesPath, "apple-ai") : join(app.getAppPath(), "dist", "apple-ai") });
const appleEnabled = async () => (await credentialVault().getCredential("apple", "desktop")) !== null;
const localAsrHelper = process.env.ORBITAL_ASR_BINARY ?? (app.isPackaged
  ? join(process.resourcesPath, "tools", "asr", process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli")
  : join(app.getAppPath(), "dist", "tools", "asr", process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli"));
const tinyAsrDir = join(app.getAppPath(), "dist", "tinyasr");
const tinyAsrHelper = ["helper.js", "tinyasr.wasm", "silero_vad.onnx.gz"].every((file) => existsSync(join(tinyAsrDir, file)))
  ? join(tinyAsrDir, "helper.js") : undefined;
// Offer only the models whose engine is in this build; whisper.cpp is optional when packaging.
const localAsrCatalog = LOCAL_ASR_MODEL_CATALOG.filter(([, , file]) => isTinyAsrModel(file) ? !!tinyAsrHelper : existsSync(localAsrHelper));
const localAsrModelManager = new LocalAsrModelManager({
  root: join(app.getPath("userData"), "models", "whisper"),
  helperReady: localAsrCatalog.length > 0,
  catalog: localAsrCatalog,
  override: process.env.ORBITAL_ASR_MODEL || null,
  isModelInUse: (path): boolean => localAsr.isModelInUse(path),
});
const localAsr = new LocalSpeechService({
  helper: localAsrHelper,
  tinyAsrHelper,
  model: () => localAsrModelManager.selectedPath(),
  device: process.env.ORBITAL_ASR_DEVICE === "metal" || process.env.ORBITAL_ASR_DEVICE === "vulkan" || process.env.ORBITAL_ASR_DEVICE === "cpu"
    ? process.env.ORBITAL_ASR_DEVICE
    : "unknown",
});
const byok = createByokGateway({
  importOutputs: (request) => dapi.callRenderer("byok_import", request) as Promise<ByokImportedFile[]>,
  recovery: new FalRecovery(join(app.getPath("userData"), "fal-recovery")),
  projectId: async (dir) => (await getProject(dir))?.id,
}, appleAi.speak, appleAi.upscale);

// The MCP server agents and the diffusion CLI talk to. Started once the app is
// ready; renderer tools create the window when there is none.
const aiSource = new AiSourceStore(join(app.getPath("userData"), "ai-source.json"));

// The film production harness: main renders, measures and judges; the renderer only draws what it is asked for.
const productionDir = join(app.getPath("userData"), "production");
const productionSettings = new ProductionSettings(join(productionDir, "settings.json"));
const production: ProductionEngine = new ProductionEngine(new ProductionStore(join(productionDir, "production.sqlite"), join(productionDir, "artifacts")), {
  version: app.getVersion(),
  frames: (request, project, signal) => dapi.callRenderer("production_frames", request, signal, project) as Promise<ProductionFramesResult>,
  videoFrames: (request, project, signal) => dapi.callRenderer("production_video_frames", request, signal, project) as Promise<ProductionVideoFramesResult>,
  compare: (request, project, signal) => dapi.callRenderer("production_compare", request, signal, project) as Promise<ProductionCompareResult>,
  changed: (project) => {
    // The window knows its project by the spelling it opened it with.
    const window = openProjects.windowOf(project);
    const dir = openProjects.dirOf(window);
    if (window && dir) mainBridge.emit(window, MAIN_CHANNELS.PRODUCTION_CHANGED, { dir });
  },
  prepare: nameElements,
  reviewer: createReviewer(app.getPath("userData")),
  confirm: async (message, detail) =>
    (await dialog.showMessageBox({ type: "question", message, detail, buttons: ["Confirm", "Cancel"], defaultId: 1, cancelId: 1 })).response === 0,
  decodeImage: (png) => {
    const image = nativeImage.createFromBuffer(Buffer.from(png));
    return image.isEmpty() ? null : { ...image.getSize(), pixels: image.toBitmap() };
  },
});

const dapi = new DapiServer({
  version: app.getVersion(),
  mcpPort: mcpPortForChannel(channel),
  logs: () => logBuffer,
  docsDir: docsDir(),
  shrinkImage: (image) => nativeImage.createFromBuffer(Buffer.from(image)).toJPEG(80),
  notes: new NoteStore(join(app.getPath("userData"), "agent-notes.sqlite")),
  production,
  productionEnabled: () => productionSettings.get(),
  window: {
    visible: () => windows.visible(),
    show: () => showApp(),
    hide: () => windows.hide(),
    acquire: () => windows.acquire(),
    openWindow: (path) => {
      const window = windows.open("/");
      // Taken before the page loads, so a second `open` finds this window.
      openProjects.claim(window, path);
      return window;
    },
    settleWindow: (window, opened) => {
      if (!opened) window.destroy();
    },
    hold: (window) => windows.hold(window),
    activity: () => windows.activity(),
    openProjects: () => openProjects.list(),
    windowOf: (path) => openProjects.windowOf(path),
    projectAround: (path) => projectFolderAround(path, [...windowState.list(), ...openProjects.list().map(({ dir }) => dir)]),
    canReopen: (path) => projectFolderIn(path, windowState.list()) !== null,
    lastProject: () => windowState.last(),
  },
  onToolCall: (props) => track("tool_called", props),
  byok,
  aiSource: () => aiSource.get(),
  byokTranscribe: async () => (await appleEnabled()) && (await appleAi.status()).transcribe,
  localSpeech: () => aiSource.getLocalSpeechEnabled(),
});

function captureConsole(window: BrowserWindow) {
  window.webContents.on("console-message", ({ level, message, lineNumber, sourceId }) => {
    pushLog(level, message, sourceId ? `${sourceId}:${lineNumber}` : "");
  });
  window.webContents.on("preload-error", (_event, path, error) => {
    pushLog("error", `Preload error: ${error.message}`, path);
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    pushLog("error", `Renderer process gone: ${details.reason} (exit code ${details.exitCode})`, "");
  });
}

function findProtocolUrl(argv: string[]): string | null {
  return argv.find((arg) => arg.startsWith(`${AUTH_PROTOCOL}://`)) ?? null;
}

function isHiddenLaunch(argv: string[]): boolean {
  return argv.includes("--hidden");
}

function deliverProjectFile(filePath: string, target: BrowserWindow): void {
  // Keep the request until the renderer takes it, including during a reload.
  pendingProjectFiles.set(target, filePath);
  mainBridge.emit(target, MAIN_CHANNELS.PROJECTS_OPEN_REQUESTED, undefined);
}

function takePendingProjectFile(window: BrowserWindow | null): string | null {
  const path = (window && pendingProjectFiles.get(window)) ?? null;
  if (window) pendingProjectFiles.delete(window);
  return path;
}

async function openIncomingProjectFile(filePath: string): Promise<void> {
  if (!isProjectFile(filePath)) return;
  // A window already there asks where the project goes; restored ones keep theirs.
  const current = windows.visible() ? windows.current() : null;
  const target = openProjects.windowOf(filePath)
    ?? current ?? windows.open("/");
  if (openProjects.windowOf(filePath) !== target) deliverProjectFile(filePath, target);
  await windows.show(target);
}

// The channel-specific protocol's auth and checkout hosts route separately.
function deepLinkChannel(url: string): DeepLinkChannel | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }

  if (host === "auth") return MAIN_CHANNELS.AUTH_CALLBACK;
  if (host === "checkout") return MAIN_CHANNELS.CHECKOUT_CALLBACK;
  return null;
}

function deliverDeepLink(url: string) {
  const channel = deepLinkChannel(url);
  if (!channel) return;

  // A link that arrives before the page can receive it is parked rather than
  // pushed: the renderer's subscription only exists once the component holding
  // it mounts, which is well after did-finish-load. Parked links are handed
  // over by the take* handlers below, which every consumer calls on mount.
  const window = windows.current();
  if (!window || window.webContents.isLoading()) {
    pendingDeepLinks.set(channel, url);
    return;
  }

  mainBridge.emit(window, channel, { url });
}

function takePendingDeepLink(channel: DeepLinkChannel): string | null {
  const url = pendingDeepLinks.get(channel) ?? null;
  pendingDeepLinks.delete(channel);
  return url;
}

async function setFileInputFiles(wc: WebContents, selector: string, absolutePath: string) {
  // Stay attached between calls — attach/detach dominates the cost of a
  // transfer, and file materialization happens in bursts.
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  const { root } = await wc.debugger.sendCommand("DOM.getDocument");
  const { nodeId } = await wc.debugger.sendCommand("DOM.querySelector", {
    nodeId: root.nodeId,
    selector,
  });
  if (!nodeId) throw new Error(`Selector not found: ${selector}`);
  await wc.debugger.sendCommand("DOM.setFileInputFiles", {
    files: [absolutePath],
    nodeId,
  });
}

/** Lets go of the project open in `window`: its folder is no longer watched, and any window may open it. */
function releaseProject(window: BrowserWindow): void {
  const dir = openProjects.dirOf(window);
  if (!dir) return;
  openProjects.release(window);
  tray.refresh();
  unwatchProject(dir);
}

function transferRememberedProject(from: string, to: string): void {
  if (from === to || !windowState.forget(from)) return;
  windowState.remember(to);
  tray.refresh();
}

/** The window a request came from. */
const windowOf = (event: IpcMainEvent): BrowserWindow | null => BrowserWindow.fromWebContents(event.sender);

// A window, not shown: WindowHost decides when it is.
function createWindow(route?: string): BrowserWindow {

  const options: Electron.BrowserWindowConstructorOptions = {
    show: false,
    width: 1200,
    height: 800,
    // The editor's toolbar (352) fits between the chat (340) and the inspector (264),
    // and the chat keeps room for its panels above the timeline.
    minWidth: 980,
    minHeight: 700,
    webPreferences: {
      preload: join(app.getAppPath(), "dist", "preload.js"),
      // Hidden windows are kept briefly for agent calls, but should not keep
      // Chromium's renderer at foreground scheduling priority.
      backgroundThrottling: true,
    },
  }

  if (process.platform === "darwin") {
    options.titleBarStyle = "hiddenInset" as const;
    options.trafficLightPosition = { x: 14, y: 14 };
    options.vibrancy = "sidebar" as const;
    options.backgroundColor = "#00000000";
  }

  if (process.platform === "win32") {
    options.titleBarStyle = "hidden" as const;
    options.titleBarOverlay = { ...WINDOWS_OVERLAY_COLORS.dark, height: WINDOWS_OVERLAY_HEIGHT };
    options.autoHideMenuBar = true;
    options.backgroundColor = WINDOWS_OVERLAY_COLORS.dark.color;

    if (!app.isPackaged) {
      options.icon = join(app.getAppPath(), "assets", isBeta ? "icon-beta.png" : "icon-dev.png");
    }
  }

  const window = new BrowserWindow(options);
  memoryMonitor?.sample("window-created");

  captureConsole(window);
  attachContextMenu(window);
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[renderer] did-fail-load ${errorCode} ${errorDescription} ${validatedURL}`);
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    memoryMonitor?.sample(`renderer-gone:${details.reason}`);
    console.error(`[renderer] render-process-gone reason=${details.reason} exitCode=${details.exitCode}`);
    if (details.reason !== "clean-exit") restartWithoutGpu();
  });
  window.webContents.on("unresponsive", () => {
    memoryMonitor?.sample("renderer-unresponsive");
    console.error("[renderer] unresponsive");
  });

  applyCornerRadius(window, MACOS_CORNER_RADIUS);
  applyBackdrop(window);

  window.once("ready-to-show", () => {
    startupPainted = true;
    applyCornerRadius(window, MACOS_CORNER_RADIUS);
    applyBackdrop(window);
  });

  window.on("show", () => {
    applyCornerRadius(window, MACOS_CORNER_RADIUS);
    applyBackdrop(window);
  });

  window.on("enter-full-screen", () => {
    applyCornerRadius(window, 0);
    mainBridge.emit(window, MAIN_CHANNELS.WINDOW_FULLSCREEN_CHANGE, { fullscreen: true });
  });
  window.on("leave-full-screen", () => {
    applyCornerRadius(window, MACOS_CORNER_RADIUS);
    mainBridge.emit(window, MAIN_CHANNELS.WINDOW_FULLSCREEN_CHANGE, { fullscreen: false });
  });
  // A reload drops the page's project; the page takes it again when it reopens it.
  // The first load is not one: the window may have been created for a project.
  window.webContents.once("did-navigate", () => {
    window.webContents.on("did-navigate", () => releaseProject(window));
  });
  window.on("closed", () => {
    memoryMonitor?.sample("window-closed");
    releaseProject(window);
  });

  if (!app.isPackaged) {
    window.loadURL(route ? `${DEV_URL}#${route}` : DEV_URL);
  } else {
    window.loadFile(PACKAGED_ENTRY, route ? { hash: route } : {});
  }

  return window;
}

if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(AUTH_PROTOCOL, process.execPath, [
    join(process.cwd(), process.argv[1]!),
  ]);
} else {
  app.setAsDefaultProtocolClient(AUTH_PROTOCOL);
}

if (squirrelLaunch) {
  // Update.exe is at work; handleSquirrelEvent quits the app when it is done.
} else if (app.requestSingleInstanceLock()) {
  if (isHiddenLaunch(process.argv)) {
    app.dock?.hide();
  }

  quitGuard = new QuitGuard({
    visible: () => windows.visible(),
    show: () => windows.show(),
    current: () => windows.current(),
    all: () => windows.all(),
    projects: () => openProjects.list().length,
  });

  app.on("second-instance", (_event, argv, cwd) => {
    const projectFile = projectFileFromArgv(argv, cwd);
    if (projectFile) void openIncomingProjectFile(projectFile);
    const url = findProtocolUrl(argv);
    if (url) {
      deliverDeepLink(url);
    }
    if (!projectFile && !isHiddenLaunch(argv)) {
      void showApp();
    }
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    deliverDeepLink(url);
    void showApp();
  });

  app.on("open-file", (event, filePath) => {
    if (!isProjectFile(filePath)) return;
    event.preventDefault();
    if (app.isReady()) void openIncomingProjectFile(filePath);
    else pendingProjectFile = filePath;
  });

  mainBridge.handle(MAIN_CHANNELS.APP_OPEN_EXTERNAL, ({ url }) => {
    const external = externalUrl(url);
    if (!external) {
      // The scheme alone, so a token in a rejected link stays out of the log.
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1] ?? "(none)";
      console.error(`[main] refused to open an external "${scheme}" link`);
      return;
    }
    return shell.openExternal(external);
  });
  mainBridge.handle(MAIN_CHANNELS.APP_SHOW_IN_FOLDER, ({ path }) => shell.showItemInFolder(path));
  mainBridge.handle(MAIN_CHANNELS.APP_EDITORS_LIST, () => installedEditors());
  mainBridge.handle(MAIN_CHANNELS.APP_OPEN_IN_EDITOR, ({ id, dir }) => openInEditor(id, dir));
  mainBridge.handle(MAIN_CHANNELS.ANALYTICS_CONFIGURE, (config) => configureAnalytics(config));
  mainBridge.handle(MAIN_CHANNELS.AUTH_GET_PENDING_CALLBACK, () =>
    takePendingDeepLink(MAIN_CHANNELS.AUTH_CALLBACK),
  );
  mainBridge.handle(MAIN_CHANNELS.CHECKOUT_GET_PENDING_CALLBACK, () =>
    takePendingDeepLink(MAIN_CHANNELS.CHECKOUT_CALLBACK),
  );
  mainBridge.handle(MAIN_CHANNELS.WINDOW_IS_FULLSCREEN, (_request, event) => windowOf(event)?.isFullScreen() ?? false);
  mainBridge.handle(MAIN_CHANNELS.WINDOW_SET_COLOR_MODE, ({ mode }, event) => setColorMode(windowOf(event), mode));
  mainBridge.handle(MAIN_CHANNELS.WINDOW_SET_BUSY, ({ busy }, event) => windows.setBusy(busy, windowOf(event)));
  mainBridge.handle(MAIN_CHANNELS.WINDOW_SHOW, (_request, event) => windows.show(windowOf(event) ?? undefined));
  mainBridge.handle(MAIN_CHANNELS.MEMORY_STATUS, () => memoryStatus);
  mainBridge.handle(MAIN_CHANNELS.MEMORY_RELEASE_IDLE, () => windows.releaseIdle());
  mainBridge.handle(MAIN_CHANNELS.MEDIA_RESOURCES, () => mediaResources());
  mainBridge.handle(MAIN_CHANNELS.WINDOW_CAPTURE, async (_request, event) => {
    const image = await event.sender.capturePage(undefined, { stayHidden: true });
    const { width, height } = image.getSize();
    const png = image.toPNG();
    // A plain Uint8Array over the PNG, so the renderer sees bytes and not a Buffer.
    return { png: new Uint8Array(png.buffer, png.byteOffset, png.byteLength), width, height };
  });
  mainBridge.handle(MAIN_CHANNELS.CLIPBOARD_PATHS, () => clipboardPaths());
  mainBridge.handle(MAIN_CHANNELS.LOGS_GET, () => logBuffer);
  mainBridge.handle(MAIN_CHANNELS.AGENT_CHAT_ENDPOINT, () => agentChatEndpoint());
  mainBridge.handle(MAIN_CHANNELS.MCP_STATUS, () => mcpStatus());
  mainBridge.handle(MAIN_CHANNELS.MCP_APPLY, (request) => applyMcp(request));
  mainBridge.handle(MAIN_CHANNELS.CLI_STATUS, () => cliStatus());
  mainBridge.handle(MAIN_CHANNELS.CLI_INSTALL, () => installCli());
  mainBridge.handle(MAIN_CHANNELS.CLI_UNINSTALL, () => uninstallCli());
  mainBridge.handle(MAIN_CHANNELS.ACP_INSTALL, (request, event) =>
    installAcpAgent(request, (message) => {
      mainBridge.emit(windowOf(event), MAIN_CHANNELS.ACP_INSTALL_PROGRESS, {
        id: request.id,
        status: "running",
        message,
      });
    }).then((installed) => {
      mainBridge.emit(windowOf(event), MAIN_CHANNELS.ACP_INSTALL_PROGRESS, {
        id: request.id,
        status: "completed",
        message: `${request.name} installed successfully.`,
        progress: 100,
      });
      return installed;
    }).catch((error) => {
      mainBridge.emit(windowOf(event), MAIN_CHANNELS.ACP_INSTALL_PROGRESS, {
        id: request.id,
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }),
  );
  mainBridge.handle(MAIN_CHANNELS.ACP_INSTALLED, () => installedAcpAgents());
  const blenderSkillDir = join(app.getPath("userData"), "blender", "skill");
  mainBridge.handle(MAIN_CHANNELS.BLENDER_CHECK, ({ skillDir }) => checkBlender([skillDir, blenderSkillDir]));
  mainBridge.handle(MAIN_CHANNELS.BLENDER_SETUP, async ({ step }) => {
    await (step === "skill" ? installBlenderSkill(blenderSkillDir) : installBlenderPackages());
    return { skillDir: blenderSkillDir };
  });
  mainBridge.handle(MAIN_CHANNELS.BLENDER_FILMS, ({ projectDir, extra }) => blenderFilms.list(projectDir, extra));
  mainBridge.handle(MAIN_CHANNELS.BLENDER_CREATE, ({ projectDir, skillDir, prompt }) => blenderFilms.create(projectDir, skillDir, prompt));
  mainBridge.handle(MAIN_CHANNELS.BLENDER_RENDER, ({ dir, skillDir, quality, mode }) => blenderFilms.render(dir, skillDir, quality, mode));
  mainBridge.handle(MAIN_CHANNELS.BLENDER_STOP, ({ dir }) => blenderFilms.stop(dir));
  mainBridge.handle(MAIN_CHANNELS.BLENDER_QUEUE_ACTION, ({ dir, action }) => blenderFilms.setQueueState(dir, action));
  mainBridge.handle(MAIN_CHANNELS.BLENDER_ADD, ({ dir, projectDir }) => blenderFilms.add(dir, projectDir));
  const trustedContents = (event: IpcMainEvent) => windows.all().find((window) => window.webContents === event.sender)?.webContents;
  const appUrl = app.isPackaged ? pathToFileURL(PACKAGED_ENTRY).href : new URL(DEV_URL).href;
  registerCredentialIpc(mainBridge, credentialVault(), trustedContents, appUrl);
  registerAiSourceIpc(mainBridge, aiSource, () => byok.activeProvider(), () => windows.all(), appUrl);
  registerProductionSettingsIpc(mainBridge, productionSettings, () => windows.all(), appUrl);
  registerAppleAiIpc(mainBridge, appleAi, appleEnabled, () => aiSource.get(), trustedContents, appUrl);
  registerLocalAsrIpc(mainBridge, localAsr, trustedContents, appUrl);
  registerLocalAsrModelIpc(mainBridge, localAsrModelManager, trustedContents, appUrl, () => windows.all());
  void localAsrModelManager.prepare().catch((error) => console.error("[local speech] Could not read models", error));
  registerByokIpc(mainBridge, byok, trustedContents, appUrl, () => dapi.byokSocketListening);
  registerProductionIpc(mainBridge, production, trustedContents, appUrl, (event, dir) => {
    const window = windowOf(event);
    return window && openProjects.windowOf(dir) === window ? openProjects.dirOf(window) : null;
  });
  const oauthVault = new OAuthTokenVault(join(app.getPath("userData"), "oauth-session.json"), safeStorage);
  const syncQueue = createOfflineSyncQueue({
    isOnline: () => net.isOnline(),
    transport: async () => ({
      ok: false,
      kind: "transient",
      message: "Cloud sync transport is not configured",
    }),
  });
  registerSyncAndAuthIpc(mainBridge, {
    oauthVault,
    syncQueue,
    getContents: trustedContents,
    appUrl,
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_PICK_FOLDER, (_request, event) => pickFolder(windowOf(event)));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_PICK_FILE, (_request, event) => pickProjectFile(windowOf(event)));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_OPEN_FILE, ({ filePath }, event) => openProjectFile(windowOf(event), filePath));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_TAKE_OPEN_FILE, (_request, event) => takePendingProjectFile(windowOf(event)));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_GET, ({ dir, opening }) => getProject(dir, opening));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_INIT, ({ dir }, event) => initProject(windowOf(event), dir));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_RESOLVE, ({ dir }) => resolveProject(dir));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_FIND_MOVED, ({ dir, id }) => findMovedProject(dir, id));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_ASK_MISSING, ({ displayName, dir }, event) =>
    askAboutMissingProject(windowOf(event), displayName, dir),
  );
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_CREATE, () => createProject());
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_PICK_SAVE, ({ dir, name, startIn, action }, event) =>
    pickSaveLocation(windowOf(event), dir, name, startIn, action),
  );
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_SAVE, async ({ dir, target }) => {
    const saved = await saveProject(dir, target);
    transferRememberedProject(dir, saved.dir);
    return saved;
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_MOVE, ({ dir, target }, event) => {
    openProjects.refuseElsewhere(windowOf(event), dir);
    return moveProject(dir, target).then((moved) => {
      transferRememberedProject(dir, moved.dir);
      return moved;
    });
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_RENAME, ({ dir, displayName }, event) => {
    openProjects.refuseElsewhere(windowOf(event), dir);
    return renameProject(dir, displayName);
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_DUPLICATE, ({ dir, target, collect }) => duplicateProject(dir, target, collect));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_DELETE, ({ dir }, event) => {
    openProjects.refuseElsewhere(windowOf(event), dir);
    return deleteProject(dir).then((deleted) => {
      if (windowState.forget(dir)) tray.refresh();
      return deleteProjectChats(deleted);
    });
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_SHOW_OPEN, async ({ dir }) => {
    const window = openProjects.windowOf(dir);
    if (window) await windows.show(window);
    return window !== null;
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_OPEN_WINDOW, async ({ dir, ref }) => {
    let window = openProjects.windowOf(dir);
    if (!window) {
      window = windows.open(`/projects/${encodeURIComponent(ref)}`);
      // Taken before the page loads, so a second ask finds this window.
      openProjects.claim(window, dir);
    }
    await windows.show(window);
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_CLAIM, async ({ dir }, event) => {
    const window = windowOf(event);
    if (!window) return false;
    if (dir === null) {
      // Not in releaseProject: a window torn down, by quitting or idling out, keeps its place.
      const left = openProjects.dirOf(window);
      if (left && isOut(window)) windowState.forget(left);
      releaseProject(window);
      return true;
    }
    const previous = openProjects.dirOf(window);
    if (openProjects.claim(window, dir)) {
      if (previous && previous !== openProjects.dirOf(window)) {
        if (isOut(window)) windowState.forget(previous);
        unwatchProject(previous);
      }
      rememberProject(window);
      tray.refresh();
      return true;
    }
    await windows.show(openProjects.windowOf(dir) ?? undefined);
    return false;
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_COMPILE, ({ dir }) => compileProject(dir));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_WRITE, ({ dir, edits }) => {
    countCanvasEdits(edits.map((edit) => edit.kind));
    return writeProject(dir, edits);
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_WATCH, ({ dir }, event) => {
    const window = windowOf(event);
    if (window && !openProjects.claim(window, dir)) throw new Error("This project is open in another window.");
    if (window) windowState.ensure(dir);
    if (window) rememberProject(window);
    tray.refresh();
    watchProject(window, dir);
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_UNWATCH, ({ dir }, event) => {
    const window = windowOf(event);
    const owner = openProjects.windowOf(dir);
    if (owner && owner !== window) return;
    if (window && owner === window) {
      openProjects.release(window);
      if (isOut(window)) windowState.forget(dir);
    }
    tray.refresh();
    unwatchProject(dir);
  });
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_MANIFEST_READ, ({ dir }) => readManifest(dir));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE, ({ dir, manifest }) => writeManifest(dir, manifest));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_CONFIG_READ, ({ dir }) => readConfig(dir));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_CONFIG_WRITE, ({ dir, config }) => writeConfig(dir, config));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_FS_LIST, ({ dir, source }) => listEntries(dir, source));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_FS_STAT, ({ dir, source }) => statEntry(dir, source));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_FS_REMOVE, ({ dir, path }) => removeEntry(dir, path));
  mainBridge.handle(MAIN_CHANNELS.PROJECTS_FS_REAL_PATH, ({ dir, source }) => realPathEntry(dir, source));
  mainBridge.handle(MAIN_CHANNELS.FILE_TRANSFER, ({ selector, absolutePath }, event) =>
    setFileInputFiles(event.sender, selector, absolutePath),
  );

  mainBridge.handle(MAIN_CHANNELS.FILE_WRITE_OPEN, async ({ path, exclusive }) => {
    await mkdir(dirname(path), { recursive: true });

    // `exclusive` means the name must be free, so it is taken now rather than
    // at the rename below — the empty file that reserves it is renamed over
    // when the write finishes, and removed when it is abandoned.
    if (exclusive) {
      noteContent(path, "");
      await (await open(path, "wx")).close();
    }

    // The bytes go to a temp file beside the destination and are renamed into
    // place once they are whole. Nothing ever sees half an asset — not the
    // watcher, not a scan of the library, not an import — so there is no
    // window anyone has to be kept out of.
    const temp = tempPathFor(path);
    const handle = await open(temp, "wx");
    const id = randomUUID();
    openWrites.set(id, { handle, path, temp, reserved: exclusive === true });
    return { id };
  });

  mainBridge.handle(MAIN_CHANNELS.FILE_WRITE_CHUNK, async ({ id, data, position }) => {
    const entry = openWrites.get(id);
    if (!entry) throw new Error(`No open file for write id ${id}`);
    await entry.handle.write(data, 0, data.byteLength, position);
  });

  mainBridge.handle(MAIN_CHANNELS.FILE_WRITE_CLOSE, async ({ id }) => {
    const entry = openWrites.get(id);
    if (!entry) return;
    openWrites.delete(id);
    try {
      await entry.handle.close();
      // Claimed before the rename, which is the first and only moment the
      // destination changes (see `noteRenamed`).
      await noteRenamed(entry.temp, entry.path);
      await rename(entry.temp, entry.path);
    } catch (error) {
      await unlink(entry.temp).catch(() => { });
      throw error;
    }
  });

  // Abort: close the fd and drop the temp file (cancel / error cleanup). The
  // destination is left alone — an abandoned write never reached it — bar the
  // name an `exclusive` open reserved, which is given back.
  mainBridge.handle(MAIN_CHANNELS.FILE_WRITE_ABORT, async ({ id }) => {
    const entry = openWrites.get(id);
    if (!entry) return;
    openWrites.delete(id);
    try {
      await entry.handle.close();
    } finally {
      await unlink(entry.temp).catch(() => { });
      if (entry.reserved) {
        noteContent(entry.path, null);
        await unlink(entry.path).catch(() => { });
      }
    }
  });

  app.whenReady().then(async () => {
    powerMonitor.on("shutdown", () => quitGuard.allow());
    if (process.platform === "darwin") {
      const updateThermalPressure = (state: Electron.PowerMonitorThermalStateChangeEventParams["state"]) => {
        const next = state === "serious" || state === "critical";
        if (next === thermalPressure) return;
        thermalPressure = next;
        emitMediaResources();
      };
      powerMonitor.on("thermal-state-change", ({ state }) => updateThermalPressure(state));
      updateThermalPressure(powerMonitor.getCurrentThermalState());
    }
    // A signal is a script or the system ending the app, with nobody to ask.
    process.on("SIGTERM", () => quitGuard.quit());
    process.on("SIGINT", () => quitGuard.quit());
    await byok.restore().catch(() => console.warn("[byok] could not load fal.ai recovery"));
    if (!app.isPackaged && process.platform === "darwin") {
      const devIcon = nativeImage.createFromPath(
        join(app.getAppPath(), "assets", isBeta ? "icon-beta.png" : "icon-dev.png"),
      );
      if (!devIcon.isEmpty()) app.dock?.setIcon(devIcon);
    }

    setupAppMenu(
      () => {
        void showApp().then(() => {
          const window = windows.current();
          if (window) mainBridge.emit(window, MAIN_CHANNELS.APP_SETTINGS, undefined);
        });
      },
      async () => {
        const filePath = await pickProjectFile(windows.current());
        if (!filePath) return;
        await openIncomingProjectFile(filePath);
      },
    );
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(true));
    session.defaultSession.setPermissionCheckHandler(() => true);
    session.defaultSession.setDevicePermissionHandler(() => true);

    const url = findProtocolUrl(process.argv);
    if (url) deliverDeepLink(url);
    const projectFile = projectFileFromArgv(process.argv);
    if (projectFile) pendingProjectFile = projectFile;

    dapi.start();
    byok.startRecovery(() => aiSource.get() === "byok", () => openProjects.list().map(({ dir }) => dir));
    // The chat's sessions get the MCP server by URL.
    dapi.mcpUrl().then((url) =>
      configureAgentChat({
        dataDir: join(app.getPath("userData"), "agent-chat"),
        mcpUrl: url,
        // Also in the system prompt: Codex defers MCP servers and pi has none, so the server's own copy may go unread.
        instructions: instructions(docsDir()),
        version: app.getVersion(),
      }),
    );
    refreshCliShim();
    healMcpRegistrations();
    startAnalytics(windows);
    memoryMonitor = startMemoryMonitor(() => ({
      windowVisible: windows.visible(),
      rendererPid: windows.current()?.webContents.getOSProcessId() ?? null,
      windows: windows.all().map((window) => ({
        pid: window.webContents.getOSProcessId(), visible: window.isVisible(), minimized: window.isMinimized(),
      })),
    }), (status) => {
      const wasPressured = memoryStatus !== null;
      const changed = memoryStatus?.kind !== status?.kind;
      memoryStatus = status;
      if (wasPressured !== (status !== null)) emitMediaResources();
      if (!changed) return;
      tray.refresh();
      for (const window of windows.all()) mainBridge.emit(window, MAIN_CHANNELS.MEMORY_STATUS_CHANGED, status);
    });
    tray.start();

    // Opened by a person (Finder, Dock, Start menu): show the editor
    if (pendingProjectFile || !isHiddenLaunch(process.argv)) {
      void (pendingProjectFile ? openIncomingProjectFile(pendingProjectFile) : showApp());
      pendingProjectFile = null;
    }
  });

  app.on("before-quit", (event) => {
    if (event.defaultPrevented) return;
    memoryMonitor?.stop();
    memoryMonitor = null;
    byok.stopRecovery();
    unwatchAll();
    stopAgentChat();
    blenderFilms.stopAll();
    dapi.stop();
    tray.destroy();
  });
  app.on("will-quit", (event) => {
    if (!localAsrModelManager.downloading) return;
    event.preventDefault();
    void localAsrModelManager.stop().then(() => app.quit(), (error) => {
      console.error("[local speech] Could not stop model downloads", error);
      app.quit();
    });
  });

  // No window is no reason to quit: the app keeps serving agents from the
  // tray, and the window is destroyed whenever it idles out. Only Quit ends it.
  app.on("window-all-closed", () => { });

  // The Dock icon, or launching the app again while it runs.
  app.on("activate", () => void showApp());
} else {
  app.quit();
}
