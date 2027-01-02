/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Wire-level channels — the only raw ipcRenderer/ipcMain channels in play for
// the main↔renderer request/event protocol. Everything else multiplexes
// through these via an envelope carrying the logical MAIN_CHANNELS name and
// (for requests) a UUID for correlation.
//
// Tool calls from the MCP server use their own wire (DAPI_WIRE in
// @orbital/dapi), in the other direction: main asks, the renderer answers.
import type { ByokJobView, ByokProvider, ByokTarget, LogEntry, ProductionView, ScreenshotResult } from "@orbital/dapi";
import type { ProviderId } from "@orbital/ai-providers/catalog";
import type { SourceEdit, WriteResult } from "./edit-types";

export type BlenderQuality = "glance" | "small" | "full";
export type BlenderRenderMode = "auto" | "low-load" | "cpu";
export type BlenderQueueAction = "pause" | "resume" | "cancel";

/** Electron working sets and physical capacity, in bytes. */
export type MemoryStatus = { kind: "system" | "orbital"; orbital: number; total: number };

/** Resource limits for preview atlases and background asset derivations. */
export type MediaResources = { totalMemory: number; memoryPressure: boolean; thermalPressure: boolean; windowCount: number };

export type BlenderCheck = {
  /** Null until the Blender skill is on this machine. */
  skillDir: string | null;
  ready: boolean;
  checks: { name: string; state: "ok" | "missing" | "note" | "optional"; text: string; fix: string }[];
};

export type BlenderVersion = {
  /** The joined film, or null when there is none yet. */
  path: string | null;
  updatedAt: number;
  /** The film's sources changed after it was rendered. */
  stale: boolean;
  /** Pictures on disk that still match the scenes, out of those this quality draws. */
  done: number;
  total: number;
};

export type BlenderFilm = {
  dir: string;
  name: string;
  /** False when a folder opened from outside the project is gone. */
  found: boolean;
  /** 0 until the agent has written the film's clock (cut.json). */
  shots: number;
  seconds: number;
  /** Full size, "1920x1080". */
  size: string;
  updatedAt: number;
  versions: Record<BlenderQuality, BlenderVersion>;
  /** The current final render was already copied into the project. */
  added: boolean;
  /** Project-relative asset paths copied from this particular film by Orbital. */
  importedAssets?: string[];
  job: { quality: BlenderQuality; secondsLeft: number | null } | null;
  queue?: { quality: BlenderQuality; state: "queued" | "paused"; position: number | null };
  /** `shot` is the one that could not be drawn, when the renderer names it. */
  error: { quality: BlenderQuality; shot: string | null; message: string; log: string } | null;
};

export const MAIN_WIRE = {
  REQUEST: "main:request",
  RESPONSE: "main:response",
  EVENT: "main:event",
} as const;

export type MainWireChannel = (typeof MAIN_WIRE)[keyof typeof MAIN_WIRE];

// Logical channels. Two categories:
//   • Renderer→Main requests (request + response)
//   • Main→Renderer events   (push, no response)
// Tool calls are not here: they arrive from main over DAPI_WIRE and are
// answered by the renderer's handlers (apps/web/src/dapi).
export const MAIN_CHANNELS = {
  // Renderer→Main requests
  APP_OPEN_EXTERNAL: "app:open-external",
  APP_SHOW_IN_FOLDER: "app:show-in-folder",
  APP_EDITORS_LIST: "app:editors-list",
  APP_OPEN_IN_EDITOR: "app:open-in-editor",
  APP_QUIT_SHOWN: "app:quit-shown",
  APP_QUIT: "app:quit",
  APP_FLUSH_DONE: "app:flush-done",
  ANALYTICS_CONFIGURE: "analytics:configure",
  ANALYTICS_CONSENT_GET: "analytics:consent-get",
  ANALYTICS_CONSENT_SET: "analytics:consent-set",
  AUTH_GET_PENDING_CALLBACK: "auth:get-pending-callback",
  CHECKOUT_GET_PENDING_CALLBACK: "checkout:get-pending-callback",
  WINDOW_IS_FULLSCREEN: "window:is-fullscreen",
  WINDOW_SET_COLOR_MODE: "window:set-color-mode",
  WINDOW_CAPTURE: "window:capture",
  WINDOW_SET_BUSY: "window:set-busy",
  WINDOW_SHOW: "window:show",
  MEMORY_STATUS: "memory:status",
  MEMORY_RELEASE_IDLE: "memory:release-idle",
  MEDIA_RESOURCES: "media:resources",
  CLIPBOARD_PATHS: "clipboard:paths",
  FILE_TRANSFER: "file:transfer",
  FILE_WRITE_OPEN: "file:write-open",
  FILE_WRITE_CHUNK: "file:write-chunk",
  FILE_WRITE_CLOSE: "file:write-close",
  FILE_WRITE_ABORT: "file:write-abort",
  LOGS_GET: "logs:get",
  PROJECTS_PICK_FOLDER: "projects:pick-folder",
  PROJECTS_PICK_FILE: "projects:pick-file",
  PROJECTS_OPEN_FILE: "projects:open-file",
  PROJECTS_TAKE_OPEN_FILE: "projects:take-open-file",
  PROJECTS_GET: "projects:get",
  PROJECTS_INIT: "projects:init",
  PROJECTS_RESOLVE: "projects:resolve",
  PROJECTS_FIND_MOVED: "projects:find-moved",
  PROJECTS_ASK_MISSING: "projects:ask-missing",
  PROJECTS_CREATE: "projects:create",
  PROJECTS_PICK_SAVE: "projects:pick-save",
  PROJECTS_SAVE: "projects:save",
  PROJECTS_MOVE: "projects:move",
  PROJECTS_RENAME: "projects:rename",
  PROJECTS_DUPLICATE: "projects:duplicate",
  PROJECTS_DELETE: "projects:delete",
  PROJECTS_COMPILE: "projects:compile",
  PROJECTS_WRITE: "projects:write",
  PROJECTS_SHOW_OPEN: "projects:show-open",
  PROJECTS_OPEN_WINDOW: "projects:open-window",
  PROJECTS_CLAIM: "projects:claim",
  PROJECTS_WATCH: "projects:watch",
  PROJECTS_UNWATCH: "projects:unwatch",
  PROJECTS_MANIFEST_READ: "projects:manifest-read",
  PROJECTS_MANIFEST_WRITE: "projects:manifest-write",
  PROJECTS_CONFIG_READ: "projects:config-read",
  PROJECTS_CONFIG_WRITE: "projects:config-write",
  PROJECTS_FS_LIST: "projects:fs-list",
  PROJECTS_FS_STAT: "projects:fs-stat",
  PROJECTS_FS_REMOVE: "projects:fs-remove",
  PROJECTS_FS_REAL_PATH: "projects:fs-real-path",
  AGENT_CHAT_ENDPOINT: "agent-chat:endpoint",
  MCP_STATUS: "mcp:status",
  MCP_APPLY: "mcp:apply",
  CLI_STATUS: "cli:status",
  CLI_INSTALL: "cli:install",
  CLI_UNINSTALL: "cli:uninstall",
  ACP_INSTALL: "acp:install",
  ACP_INSTALLED: "acp:installed",
  ACP_INSTALL_PROGRESS: "acp:install-progress",
  BLENDER_CHECK: "blender:check",
  BLENDER_SETUP: "blender:setup",
  BLENDER_FILMS: "blender:films",
  BLENDER_CREATE: "blender:create",
  BLENDER_RENDER: "blender:render",
  BLENDER_STOP: "blender:stop",
  BLENDER_QUEUE_ACTION: "blender:queue-action",
  BLENDER_ADD: "blender:add",
  CREDENTIALS_STATUS: "credentials:status",
  CREDENTIALS_SAVE: "credentials:save",
  CREDENTIALS_ENABLE: "credentials:enable",
  CREDENTIALS_REMOVE: "credentials:remove",
  CREDENTIALS_AGENT_ACCESS: "credentials:agent-access",
  CREDENTIALS_TEST: "credentials:test",
  APPLE_AI_STATUS: "apple-ai:status",
  APPLE_REMOVE_BACKGROUND: "apple-ai:remove-background",
  APPLE_TRANSCRIBE: "apple-ai:transcribe",
  LOCAL_ASR_STATUS: "local-asr:status",
  LOCAL_ASR_TRANSCRIBE: "local-asr:transcribe",
  LOCAL_ASR_CANCEL: "local-asr:cancel",
  LOCAL_ASR_MODELS: "local-asr:models",
  LOCAL_ASR_MODEL_INSTALL: "local-asr:model-install",
  LOCAL_ASR_MODEL_CANCEL: "local-asr:model-cancel",
  LOCAL_ASR_MODEL_SELECT: "local-asr:model-select",
  LOCAL_ASR_MODEL_REMOVE: "local-asr:model-remove",
  BYOK_GENERATE: "byok:generate",
  BYOK_JOB: "byok:job",
  BYOK_DIAGNOSTICS: "byok:diagnostics",
  BYOK_JOBS: "byok:jobs",
  BYOK_AGENT_STATUS: "byok:agent-status",
  OAUTH_STATUS: "oauth:status",
  OAUTH_CLEAR: "oauth:clear",
  SYNC_QUEUE_SNAPSHOT: "sync:queue-snapshot",
  SYNC_QUEUE_RESOLVE_CONFLICT: "sync:queue-resolve-conflict",
  SYNC_ENQUEUE_PROJECT: "sync:enqueue-project",
  PRODUCTION_VIEW: "production:view",
  PRODUCTION_APPROVE_PLAN: "production:approve-plan",
  PRODUCTION_APPROVE_SHOT: "production:approve-shot",
  PRODUCTION_APPROVE_FINAL: "production:approve-final",
  PRODUCTION_GRANT_RETRIES: "production:grant-retries",
  PRODUCTION_RESTORE_CHECKPOINT: "production:restore-checkpoint",
  PRODUCTION_READ_EVIDENCE: "production:read-evidence",

  // Main→Renderer events
  APP_SETTINGS: "app:settings",
  APP_QUIT_REQUESTED: "app:quit-requested",
  APP_FLUSH_REQUESTED: "app:flush-requested",
  AUTH_CALLBACK: "auth:callback",
  CHECKOUT_CALLBACK: "checkout:callback",
  AI_SOURCE_GET: "ai-source:get",
  AI_SOURCE_SET: "ai-source:set",
  AI_SOURCE_CHANGED: "ai-source:changed",
  LOCAL_SPEECH_GET: "local-speech:get",
  LOCAL_SPEECH_SET: "local-speech:set",
  LOCAL_SPEECH_CHANGED: "local-speech:changed",
  LOCAL_ASR_MODELS_CHANGED: "local-asr:models-changed",
  PRODUCTION_ENABLED_GET: "production:enabled-get",
  PRODUCTION_ENABLED_SET: "production:enabled-set",
  PRODUCTION_ENABLED_CHANGED: "production:enabled-changed",
  WINDOW_FULLSCREEN_CHANGE: "window:fullscreen-change",
  MEMORY_STATUS_CHANGED: "memory:status-changed",
  MEDIA_RESOURCES_CHANGED: "media:resources-changed",
  PROJECTS_CHANGED: "projects:changed",
  PRODUCTION_CHANGED: "production:changed",
  PROJECTS_OPEN_REQUESTED: "projects:open-requested",
} as const;

/** Resolved .orbital document, with legacy package metadata for drafts and unmigrated folders. */
export type ProjectInfo = {
  /**
   * Document `id`: the project's identity, and the segment its URL
   * carries. Empty for a folder that predates ids and has not been opened
   * since — `PROJECTS_RESOLVE` is what gives one out.
   */
  id: string;
  /** Folder name. The user can move or rename it, so it is not the identity. */
  name: string;
  /** Document name (falls back to the legacy display name or folder name). */
  displayName: string;
  /** Absolute path of the project folder. */
  dir: string;
  /** Entry file relative to `dir`, from the document or legacy entry lookup. */
  entry: string;
  /** mtime of the entry file, ISO string. */
  modifiedAt: string;
  /** birthtime of the folder, ISO string. */
  createdAt: string;
  /**
   * Whether the folder is a draft's: in the app's drafts folder, named after
   * the id, until the user saves it somewhere of their choosing.
   */
  draft: boolean;
};

export type CompileResult =
  { ok: true; code: string } | { ok: false; error: string };

export type { SourceEdit, WriteResult };
export type CredentialProvider = ProviderId;
export type CredentialSummary = {
  provider: CredentialProvider;
  enabled: boolean;
  masked: string;
};
export type CredentialStatus = {
  storageAvailable: boolean;
  providers: CredentialSummary[];
  allowLocalAgents: Record<CredentialProvider, boolean>;
};

export type OAuthSessionStatus = {
  authenticated: boolean;
  storageAvailable: boolean;
  accountId?: string;
  email?: string;
  scope?: string;
  expiresAt?: number;
  hasRefreshToken: boolean;
};

export type SyncConflictResolution = "keep-local" | "keep-remote" | "fork-copy";

export type SyncQueueItemStatus =
  | "queued"
  | "syncing"
  | "synced"
  | "retry_scheduled"
  | "conflict"
  | "failed";

export type SyncConflictPolicy = "manual" | SyncConflictResolution;

export type SyncConflictRecord = {
  itemId: string;
  projectId?: string;
  localRevision: number;
  remoteRevision: number;
  conflictingPaths: string[];
  policy: SyncConflictPolicy;
  resolved: boolean;
};

export type SyncQueueItemView = {
  id: string;
  kind: "settings" | "project";
  projectId?: string;
  payload: unknown;
  status: SyncQueueItemStatus;
  attempts: number;
  maxRetries: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  conflict?: SyncConflictRecord;
  resolvedPolicy?: SyncConflictResolution;
};

export type SyncQueueSnapshot = {
  online: boolean;
  items: SyncQueueItemView[];
  conflicts: SyncConflictRecord[];
  pendingCount: number;
};

export type SyncProjectFileInput = {
  relativePath: string;
  content?: string;
  sizeBytes: number;
};

export type SyncEnqueueProjectRequest = {
  projectId: string;
  displayName?: string;
  baseRevision: number;
  revision?: number;
  files: SyncProjectFileInput[];
  settings?: Record<string, unknown>;
};

export type SyncEnqueueProjectResponse = {
  entry: SyncQueueItemView;
  snapshot: SyncQueueSnapshot;
};

/** The stable id an agent is addressed by over IPC and in the UI. */
export type AgentId =
  | "claude-code"
  | "claude-desktop"
  | "cursor"
  | "vscode"
  | "codex"
  | "antigravity"
  | "gemini-cli"
  | "windsurf"
  | "opencode2";

export type EditorId = "vscode" | "cursor" | "zed";

export type EditorInfo = { id: EditorId; label: string };

/** The operation that will use the folder chosen in the save picker. */
export type SaveAction = "save" | "move" | "copy" | "collect";

/** What the user wants done about a project whose folder can't be found. */
export type MissingProjectChoice = "locate" | "remove" | "cancel";

// One agent the settings page lists: whether it is set up on this machine,
// whether its config already carries the app's MCP entry, and — for the
// agents that need the bundled `dapi` binary — why this build cannot
// connect it (null when it can).
export type McpAgentStatus = {
  id: AgentId;
  label: string;
  detected: boolean;
  connected: boolean;
  /** Absolute path of the config file the entry goes into. */
  config: string;
  unavailable: string | null;
};

/** `url` is the HTTP endpoint any other agent can be pointed at by hand. */
export type McpStatus = { url: string; agents: McpAgentStatus[] };

export type McpApplyRequest = { add: AgentId[]; remove: AgentId[] };

// Per agent: written, taken out, or left as it was with the reason.
export type McpApplyResult = {
  added: AgentId[];
  removed: AgentId[];
  failures: { id: AgentId; error: string }[];
};

// Where the `diffusion` command stands. `managed` means what is there is a
// symlink (the app's own, or the dev workflow's Homebrew link), which
// "Uninstall" can remove; `available` that this build can create the app's
// link (a dev build cannot: that is `npm run link` in apps/cli).
export type CliStatus = {
  installed: boolean;
  path: string | null;
  managed: boolean;
  available: boolean;
};

// Outcome of linking the bundled diffusion CLI into PATH. "cancelled" means the
// user dismissed the macOS admin prompt — not an error, not installed.
export type CliInstallResult =
  | { status: "installed" }
  | { status: "cancelled" }
  | { status: "error"; error: string };

// Outcome of taking the symlink back out. "absent" means there was none to
// remove; "cancelled" that the admin prompt was dismissed and it stays.
export type CliUninstallResult =
  | { status: "removed" }
  | { status: "absent" }
  | { status: "cancelled" }
  | { status: "error"; error: string };

/** Where AI runs. The legacy `cloud` value remains stable for persisted settings and IPC clients. */
export type AiSource = "cloud" | "byok" | "voicestudio-local";

export type MainChannel = (typeof MAIN_CHANNELS)[keyof typeof MAIN_CHANNELS];

// Events fed by a `diffusion://` deep link. Main routes each link to exactly
// one of these by its host, so auth and checkout never consume each other's.
export type DeepLinkChannel =
  typeof MAIN_CHANNELS.AUTH_CALLBACK | typeof MAIN_CHANNELS.CHECKOUT_CALLBACK;

export type LocalAsrDevice = "cpu" | "metal" | "vulkan" | "unknown";
export const LOCAL_ASR_MAX_AUDIO_BYTES = 200 * 1024 * 1024;
export type LocalAsrStatus = {
  available: boolean;
  engine: "whisper.cpp" | "tinyasr";
  helper: string | null;
  model: string | null;
  device: LocalAsrDevice;
  reason?: string;
};
export type LocalAsrTranscribeRequest = {
  bytes: Uint8Array;
  mediaType: string;
  language?: string;
  diarize?: boolean;
  requestId?: string;
  /** Reject if Settings changed models between the status lookup and this call. */
  expectedModel?: string;
};
export type LocalAsrWord = {
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
};
export type LocalAsrCue = {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
  words?: LocalAsrWord[];
};
export type LocalAsrTranscribeResponse = {
  transcript: { version: 1; language?: string; cues: LocalAsrCue[] };
  wordTiming: "complete" | "missing";
  engine: "whisper.cpp" | "tinyasr";
  model: string | null;
  device: LocalAsrDevice;
};

export type LocalAsrModelState = {
  id: string;
  label: string;
  description: string;
  bytes: number;
  status: "available" | "downloading" | "verifying" | "installed";
  received: number;
  selected: boolean;
  error?: string;
};
export type LocalAsrModelsState = {
  helperReady: boolean;
  override: string | null;
  overrideReady: boolean;
  models: LocalAsrModelState[];
};

export type MainRequestMap = {
  [MAIN_CHANNELS.APP_OPEN_EXTERNAL]: {
    request: { url: string };
    response: void;
  };
  [MAIN_CHANNELS.AI_SOURCE_GET]: { request: void; response: AiSource };
  /** Rejects while a BYOK job is queued or running. */
  [MAIN_CHANNELS.AI_SOURCE_SET]: { request: { source: AiSource }; response: AiSource };
  [MAIN_CHANNELS.LOCAL_SPEECH_GET]: { request: void; response: boolean };
  [MAIN_CHANNELS.LOCAL_SPEECH_SET]: { request: boolean; response: boolean };
  [MAIN_CHANNELS.PRODUCTION_ENABLED_GET]: { request: undefined; response: boolean };
  [MAIN_CHANNELS.PRODUCTION_ENABLED_SET]: { request: boolean; response: boolean };
  [MAIN_CHANNELS.CREDENTIALS_STATUS]: { request: void; response: CredentialStatus };
  /** On-device Apple AI: `supported` is false off macOS or without the helper; each flag is what this Mac's OS offers. */
  [MAIN_CHANNELS.APPLE_AI_STATUS]: {
    request: void;
    response: {
      supported: boolean;
      enabled: boolean;
      speech: boolean;
      removeBackground: boolean;
      transcribe: boolean;
      upscale: boolean;
      upscaleFactors: number[];
      macos: string | null;
    };
  };
  /** PNG with alpha. Refused unless AI source is BYOK, Apple is enabled and the capability exists. */
  [MAIN_CHANNELS.APPLE_REMOVE_BACKGROUND]: { request: { bytes: Uint8Array; mediaType: string }; response: { bytes: Uint8Array } };
  /** Segments in seconds. Same refusals as remove-background. */
  [MAIN_CHANNELS.APPLE_TRANSCRIBE]: {
    request: { bytes: Uint8Array; mediaType: string; locale?: string };
    response: { locale: string; segments: { start: number; end: number; text: string }[] };
  };
  /** Embedded local ASR. The helper and model are owned by the Electron main process. */
  [MAIN_CHANNELS.LOCAL_ASR_STATUS]: {
    request: void;
    response: LocalAsrStatus;
  };
  [MAIN_CHANNELS.LOCAL_ASR_TRANSCRIBE]: {
    request: LocalAsrTranscribeRequest;
    response: LocalAsrTranscribeResponse;
  };
  [MAIN_CHANNELS.LOCAL_ASR_CANCEL]: {
    request: { requestId: string };
    response: void;
  };
  [MAIN_CHANNELS.LOCAL_ASR_MODELS]: { request: void; response: LocalAsrModelsState };
  [MAIN_CHANNELS.LOCAL_ASR_MODEL_INSTALL]: { request: { id: string }; response: LocalAsrModelsState };
  [MAIN_CHANNELS.LOCAL_ASR_MODEL_CANCEL]: { request: { id: string }; response: LocalAsrModelsState };
  [MAIN_CHANNELS.LOCAL_ASR_MODEL_SELECT]: { request: { id: string }; response: LocalAsrModelsState };
  [MAIN_CHANNELS.LOCAL_ASR_MODEL_REMOVE]: { request: { id: string }; response: LocalAsrModelsState };
  [MAIN_CHANNELS.CREDENTIALS_SAVE]: {
    request: { provider: CredentialProvider; key: string };
    response: CredentialSummary;
  };
  [MAIN_CHANNELS.CREDENTIALS_ENABLE]: {
    request: { provider: CredentialProvider; enabled: boolean };
    response: void;
  };
  [MAIN_CHANNELS.CREDENTIALS_REMOVE]: {
    request: { provider: CredentialProvider };
    response: void;
  };
  [MAIN_CHANNELS.CREDENTIALS_AGENT_ACCESS]: {
    request: { provider: CredentialProvider; allowed: boolean };
    response: void;
  };
  /** Checks the saved key without a billable request; fal answers "unavailable". */
  [MAIN_CHANNELS.CREDENTIALS_TEST]: {
    request: { provider: CredentialProvider };
    response: { result: "valid" | "invalid" | "unavailable" };
  };
  /** Starts a BYOK job with the desktop's own key; `input` is the catalog model's fields (model, prompt, …). */
  [MAIN_CHANNELS.BYOK_GENERATE]: {
    request: { provider: ByokProvider; input: Record<string, unknown>; target: ByokTarget };
    response: ByokJobView;
  };
  /** Polls (or cancels) a BYOK job; unknown or expired ids reject as not-found. */
  [MAIN_CHANNELS.BYOK_JOB]: {
    request: { id: string; cancel?: boolean };
    response: ByokJobView;
  };
  [MAIN_CHANNELS.BYOK_DIAGNOSTICS]: { request: void; response: string[] };
  /** Editor jobs, newest first, including restored fal jobs. */
  [MAIN_CHANNELS.BYOK_JOBS]: { request: void; response: ByokJobView[] };
  /** Whether agents can reach BYOK: the private socket requires macOS or Linux and may have failed to start. */
  [MAIN_CHANNELS.BYOK_AGENT_STATUS]: { request: void; response: { supported: boolean; listening: boolean } };
  // Where main sends events and as whom: on launch and every auth change.
  [MAIN_CHANNELS.ANALYTICS_CONFIGURE]: {
    request: { apiUrl: string; token: string | null };
    response: void;
  };
  [MAIN_CHANNELS.ANALYTICS_CONSENT_GET]: { request: void; response: boolean };
  [MAIN_CHANNELS.ANALYTICS_CONSENT_SET]: { request: boolean; response: boolean };
  [MAIN_CHANNELS.AUTH_GET_PENDING_CALLBACK]: {
    request: void;
    response: string | null;
  };
  [MAIN_CHANNELS.CHECKOUT_GET_PENDING_CALLBACK]: {
    request: void;
    response: string | null;
  };
  [MAIN_CHANNELS.WINDOW_IS_FULLSCREEN]: { request: void; response: boolean };
  [MAIN_CHANNELS.WINDOW_SET_COLOR_MODE]: { request: { mode: "light" | "dark" }; response: void };
  [MAIN_CHANNELS.WINDOW_CAPTURE]: { request: void; response: ScreenshotResult };
  [MAIN_CHANNELS.WINDOW_SET_BUSY]: { request: { busy: boolean }; response: void };
  [MAIN_CHANNELS.WINDOW_SHOW]: { request: void; response: void };
  [MAIN_CHANNELS.MEMORY_STATUS]: { request: void; response: MemoryStatus | null };
  [MAIN_CHANNELS.MEDIA_RESOURCES]: { request: void; response: MediaResources };
  [MAIN_CHANNELS.MEMORY_RELEASE_IDLE]: { request: void; response: number };
  [MAIN_CHANNELS.CLIPBOARD_PATHS]: { request: void; response: string[] };
  [MAIN_CHANNELS.FILE_TRANSFER]: {
    request: { selector: string; absolutePath: string };
    response: void;
  };
  [MAIN_CHANNELS.FILE_WRITE_OPEN]: {
    request: { path: string; exclusive?: boolean };
    response: { id: string };
  };
  [MAIN_CHANNELS.FILE_WRITE_CHUNK]: {
    request: { id: string; data: Uint8Array; position: number };
    response: void;
  };
  [MAIN_CHANNELS.FILE_WRITE_CLOSE]: {
    request: { id: string };
    response: void;
  };
  [MAIN_CHANNELS.FILE_WRITE_ABORT]: {
    request: { id: string };
    response: void;
  };
  // Reveals a file or folder in the OS file manager (Finder on macOS).
  [MAIN_CHANNELS.APP_SHOW_IN_FOLDER]: {
    request: { path: string };
    response: void;
  };
  // The code editors installed here that a folder can be opened in.
  [MAIN_CHANNELS.APP_EDITORS_LIST]: {
    request: void;
    response: EditorInfo[];
  };
  [MAIN_CHANNELS.APP_OPEN_IN_EDITOR]: {
    request: { id: EditorId; dir: string };
    response: void;
  };
  // The page's quit dialog is up (else main asks natively), and its Quit button.
  [MAIN_CHANNELS.APP_QUIT_SHOWN]: { request: void; response: void };
  [MAIN_CHANNELS.APP_QUIT]: { request: void; response: void };
  [MAIN_CHANNELS.APP_FLUSH_DONE]: { request: { id: string; saved?: boolean }; response: void };
  [MAIN_CHANNELS.LOGS_GET]: { request: void; response: LogEntry[] };
  [MAIN_CHANNELS.PROJECTS_PICK_FOLDER]: {
    request: void;
    response: string | null;
  };
  [MAIN_CHANNELS.PROJECTS_PICK_FILE]: {
    request: void;
    response: string | null;
  };
  [MAIN_CHANNELS.PROJECTS_OPEN_FILE]: {
    request: { filePath: string };
    response: ProjectInfo;
  };
  [MAIN_CHANNELS.PROJECTS_TAKE_OPEN_FILE]: {
    request: void;
    response: string | null;
  };
  [MAIN_CHANNELS.PROJECTS_GET]: {
    request: { dir: string; opening?: boolean };
    response: ProjectInfo | null;
  };
  [MAIN_CHANNELS.PROJECTS_INIT]: {
    request: { dir: string };
    response: ProjectInfo;
  };
  [MAIN_CHANNELS.PROJECTS_RESOLVE]: {
    request: { dir: string };
    response: ProjectInfo | null;
  };
  // The project `id` in a folder beside `dir`, which no longer holds it (a
  // folder renamed or moved in Finder); null when none does.
  [MAIN_CHANNELS.PROJECTS_FIND_MOVED]: {
    request: { dir: string; id: string };
    response: ProjectInfo | null;
  };
  // Asks what to do about a project whose folder can't be found.
  [MAIN_CHANNELS.PROJECTS_ASK_MISSING]: {
    request: { displayName: string; dir: string };
    response: MissingProjectChoice;
  };
  // A new project, as a draft called "Untitled" until it is saved.
  [MAIN_CHANNELS.PROJECTS_CREATE]: {
    request: void;
    response: ProjectInfo;
  };
  // Where to save a draft, or move a saved project; `name` fills the picker.
  [MAIN_CHANNELS.PROJECTS_PICK_SAVE]: {
    request: { dir: string; name: string; startIn: string | null; action: SaveAction };
    response: string | null;
  };
  [MAIN_CHANNELS.PROJECTS_SAVE]: {
    request: { dir: string; target: string };
    response: ProjectInfo;
  };
  [MAIN_CHANNELS.PROJECTS_MOVE]: {
    request: { dir: string; target: string };
    response: ProjectInfo;
  };
  [MAIN_CHANNELS.PROJECTS_RENAME]: {
    request: { dir: string; displayName: string };
    response: ProjectInfo;
  };
  [MAIN_CHANNELS.PROJECTS_DUPLICATE]: {
    request: { dir: string; target?: string; collect?: boolean };
    response: ProjectInfo;
  };
  [MAIN_CHANNELS.PROJECTS_DELETE]: { request: { dir: string }; response: void };
  [MAIN_CHANNELS.PROJECTS_COMPILE]: {
    request: { dir: string };
    response: CompileResult;
  };
  [MAIN_CHANNELS.PROJECTS_WRITE]: {
    request: { dir: string; edits: SourceEdit[] };
    response: WriteResult;
  };
  // Focuses the window that has the project open; false when none has.
  [MAIN_CHANNELS.PROJECTS_SHOW_OPEN]: { request: { dir: string }; response: boolean };
  // Opens the project in a window of its own. `ref` is what its URL carries.
  [MAIN_CHANNELS.PROJECTS_OPEN_WINDOW]: { request: { dir: string; ref: string }; response: void };
  // Takes the project for the asking window, or lets go of the one it has (null).
  // False when another window has it open, which is focused instead.
  [MAIN_CHANNELS.PROJECTS_CLAIM]: { request: { dir: string | null }; response: boolean };
  [MAIN_CHANNELS.PROJECTS_WATCH]: { request: { dir: string }; response: void };
  [MAIN_CHANNELS.PROJECTS_UNWATCH]: {
    request: { dir: string };
    response: void;
  };
  // The asset manifest (`assets.yml`) as plain data; null when there is none.
  [MAIN_CHANNELS.PROJECTS_MANIFEST_READ]: {
    request: { dir: string };
    response: unknown;
  };
  [MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE]: {
    request: { dir: string; manifest: unknown };
    response: void;
  };
  // The project's config: the `settings` field of its .orbital file, as
  // parsed (null when absent). The renderer owns its shape; see
  // `engine/project-config` in the web app.
  [MAIN_CHANNELS.PROJECTS_CONFIG_READ]: {
    request: { dir: string };
    response: unknown;
  };
  [MAIN_CHANNELS.PROJECTS_CONFIG_WRITE]: {
    request: { dir: string; config: unknown };
    response: void;
  };
  // Project file system, for the asset library. `source` is project-relative
  // or absolute; `path` is always project-relative. Writes stream through the
  // FILE_WRITE_* channels (which create parent directories).
  [MAIN_CHANNELS.PROJECTS_FS_LIST]: {
    request: { dir: string; source: string };
    response: FsEntry[];
  };
  [MAIN_CHANNELS.PROJECTS_FS_STAT]: {
    request: { dir: string; source: string };
    response: FsStat | null;
  };
  [MAIN_CHANNELS.PROJECTS_FS_REMOVE]: {
    request: { dir: string; path: string };
    response: void;
  };
  [MAIN_CHANNELS.PROJECTS_FS_REAL_PATH]: {
    request: { dir: string; source: string };
    response: string | null;
  };
  // Where the agent chat host listens (`ws://127.0.0.1:PORT/?token=…`); null
  // while it is starting or restarting. The only desktop IPC the chat uses.
  [MAIN_CHANNELS.AGENT_CHAT_ENDPOINT]: {
    request: void;
    response: { url: string } | null;
  };
  // The app's MCP server in the agents' configs (see mcp-install.ts), and
  // the `diffusion` command on PATH (see cli-install.ts). The install/uninstall
  // calls put the macOS admin prompt on screen.
  [MAIN_CHANNELS.MCP_STATUS]: { request: void; response: McpStatus };
  [MAIN_CHANNELS.MCP_APPLY]: { request: McpApplyRequest; response: McpApplyResult };
  [MAIN_CHANNELS.CLI_STATUS]: { request: void; response: CliStatus };
  [MAIN_CHANNELS.CLI_INSTALL]: { request: void; response: CliInstallResult };
  [MAIN_CHANNELS.CLI_UNINSTALL]: { request: void; response: CliUninstallResult };
  [MAIN_CHANNELS.ACP_INSTALL]: {
    request: import("./acp-registry").AcpInstallRequest;
    response: import("./acp-registry").InstalledAcpAgent;
  };
  [MAIN_CHANNELS.ACP_INSTALLED]: {
    request: void;
    response: import("./acp-registry").InstalledAcpAgent[];
  };
  [MAIN_CHANNELS.BLENDER_CHECK]: { request: { skillDir?: string }; response: BlenderCheck };
  [MAIN_CHANNELS.BLENDER_SETUP]: { request: { step: "skill" | "packages" }; response: { skillDir: string } };
  /** `extra` are film folders the user opened from outside the project. */
  [MAIN_CHANNELS.BLENDER_FILMS]: { request: { projectDir: string; extra: string[] }; response: BlenderFilm[] };
  [MAIN_CHANNELS.BLENDER_CREATE]: { request: { projectDir: string; skillDir: string; prompt: string }; response: { dir: string } };
  /** Adds a render to the queue; BLENDER_FILMS reports its progress. */
  [MAIN_CHANNELS.BLENDER_RENDER]: { request: { dir: string; skillDir: string; quality: BlenderQuality; mode?: BlenderRenderMode }; response: void };
  [MAIN_CHANNELS.BLENDER_STOP]: { request: { dir: string }; response: void };
  [MAIN_CHANNELS.BLENDER_QUEUE_ACTION]: { request: { dir: string; action: BlenderQueueAction }; response: void };
  /** Copies the final render into the project's assets, always under a new name. */
  [MAIN_CHANNELS.BLENDER_ADD]: { request: { dir: string; projectDir: string }; response: { output: unknown } };
  [MAIN_CHANNELS.OAUTH_STATUS]: { request: void; response: OAuthSessionStatus };
  [MAIN_CHANNELS.OAUTH_CLEAR]: { request: void; response: OAuthSessionStatus };
  [MAIN_CHANNELS.SYNC_QUEUE_SNAPSHOT]: { request: void; response: SyncQueueSnapshot };
  [MAIN_CHANNELS.SYNC_QUEUE_RESOLVE_CONFLICT]: {
    request: { entryId: string; resolution: SyncConflictResolution };
    response: SyncQueueItemView;
  };
  [MAIN_CHANNELS.SYNC_ENQUEUE_PROJECT]: {
    request: SyncEnqueueProjectRequest;
    response: SyncEnqueueProjectResponse;
  };
  // The film production harness. `stateHash` is from the view the person saw.
  [MAIN_CHANNELS.PRODUCTION_VIEW]: { request: { dir: string; productionId?: string }; response: ProductionView | null };
  [MAIN_CHANNELS.PRODUCTION_APPROVE_PLAN]: { request: { dir: string; productionId?: string; stateHash: string }; response: ProductionView };
  [MAIN_CHANNELS.PRODUCTION_APPROVE_SHOT]: { request: { dir: string; productionId?: string; shotId: string; stateHash: string; approve: boolean }; response: ProductionView };
  [MAIN_CHANNELS.PRODUCTION_APPROVE_FINAL]: { request: { dir: string; productionId?: string; stateHash: string }; response: ProductionView };
  [MAIN_CHANNELS.PRODUCTION_GRANT_RETRIES]: { request: { dir: string; productionId?: string; shotId: string; stateHash: string }; response: ProductionView };
  [MAIN_CHANNELS.PRODUCTION_RESTORE_CHECKPOINT]: { request: { dir: string; productionId?: string; checkpointId: string; stateHash: string }; response: ProductionView };
  [MAIN_CHANNELS.PRODUCTION_READ_EVIDENCE]: { request: { dir: string; evidenceId: string }; response: { bytes: Uint8Array } };
};

export type FsEntry = {
  name: string;
  kind: "file" | "directory";
  size: number;
  mtime: number;
  /** Set when the entry is a symlink; `kind` is what it points at. */
  link?: boolean;
};
export type FsStat = { size: number; mtime: number };
export type MainRequestChannel = keyof MainRequestMap;

export type MainEventMap = {
  [MAIN_CHANNELS.APP_SETTINGS]: undefined;
  // The user asked to quit; `name` is the app's, which differs per channel.
  [MAIN_CHANNELS.APP_QUIT_REQUESTED]: { name: string; count: number };
  // Flush edits before quitting or unloading an idle editor.
  [MAIN_CHANNELS.APP_FLUSH_REQUESTED]: { id: string; unloading?: boolean };
  [MAIN_CHANNELS.AUTH_CALLBACK]: { url: string };
  [MAIN_CHANNELS.CHECKOUT_CALLBACK]: { url: string };
  [MAIN_CHANNELS.AI_SOURCE_CHANGED]: AiSource;
  [MAIN_CHANNELS.LOCAL_SPEECH_CHANGED]: boolean;
  [MAIN_CHANNELS.PRODUCTION_ENABLED_CHANGED]: boolean;
  [MAIN_CHANNELS.WINDOW_FULLSCREEN_CHANGE]: { fullscreen: boolean };
  [MAIN_CHANNELS.MEMORY_STATUS_CHANGED]: MemoryStatus | null;
  [MAIN_CHANNELS.MEDIA_RESOURCES_CHANGED]: MediaResources;
  [MAIN_CHANNELS.PROJECTS_OPEN_REQUESTED]: undefined;
  // A file inside a watched project folder changed (path relative to `dir`).
  [MAIN_CHANNELS.PROJECTS_CHANGED]: { dir: string; path: string };
  // The film production of the project at `dir` moved on: read PRODUCTION_VIEW again.
  [MAIN_CHANNELS.PRODUCTION_CHANGED]: { dir: string };
  [MAIN_CHANNELS.ACP_INSTALL_PROGRESS]: {
    id: string;
    status: "running" | "completed" | "failed";
    message: string;
    progress?: number;
  };
  [MAIN_CHANNELS.LOCAL_ASR_MODELS_CHANGED]: LocalAsrModelsState;
};
export type MainEventChannel = keyof MainEventMap;

export type MainRequest = {
  id: string;
  channel: MainRequestChannel;
  data: unknown;
};

export type MainEvent = {
  channel: MainEventChannel;
  data: unknown;
};

export type MainReply =
  | { id: string; ok: true; data: unknown }
  | { id: string; ok: false; error: string; /** A DapiError code, or a ByokError reason. */ code?: string };
