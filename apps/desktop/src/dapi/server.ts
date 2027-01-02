/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MCP_HOST, MCP_PATH, MCP_PORT, DapiError, LOCAL_MODEL_IDS, isByokJobId, isLocalJobId, isByokProvider, isDapiError, tools } from "@orbital/dapi";
import { BYOK_REFUSES_CLOUD, CLOUD_REFUSES_BYOK, LOCAL_REFUSES_OTHER } from "../ai-source";
import { supportsByokSocket } from "@orbital/dapi/byok-socket";
import { credentialVault } from "../credentials";
import { deliver } from "../ai-providers/deliver";
import { ByokSocketServer } from "./byok-socket";
import { readImages } from "./byok-images";
import { mainHandlers } from "./handlers";
import { DapiHttpServer } from "./http";
import { instructions } from "./docs";
import { RendererCalls } from "./renderer-calls";
import { serveCatalog } from "./tools-session";

import type { TrackProps } from "@diffusionstudio/api-contract";
import type { ByokTarget, GenerationResult, LogEntry } from "@orbital/dapi";
import type { AiSource } from "../main-channels";
import type { ByokGateway } from "../ai-providers/gateway";
import type { AppWindow, MainContext, MainToolName } from "./handler";
import type { NoteStore } from "./notes";
import type { ProductionApi } from "../production/api";
import type { ShrinkImage } from "./present";
import type { RendererHost } from "./renderer-calls";

/**
 * The name the server introduces itself with, and so the namespace an agent
 * shows the tools under: `mcp__diffusion__<tool>`. The same word as our URL
 * scheme and the CLI's primary name (`dapi` still works there too, as an
 * alias).
 */
const SERVER_NAME = "diffusion";

// Where a session's client came from. BYOK is served only to the private socket.
type Transport = "tcp" | "socket";

const BYOK_TCP_REFUSED =
  "BYOK is served only on the private macOS or Linux socket: use the diffusion CLI or 'diffusion mcp'. The local TCP endpoint never runs BYOK.";

function isByokRequest(tool: string, args: unknown): boolean {
  const { provider, id, byok, source } = args as { byok?: boolean; provider?: unknown; id?: unknown; source?: unknown };
  return (tool === "logs" && byok === true) || (tool === "generate" && provider !== undefined) || (tool === "job" && isByokJobId(id)) || (tool === "semantic_listen" && source === "byok");
}

/**
 * The AI source is a billing boundary: refused here, before any renderer,
 * network or credential use, whatever the catalog showed when the session opened.
 */
function refuseByokMode(source: AiSource, tool: string, args: unknown, transport: Transport, transcribeOk = false, localSpeech = false): void {
  const byokRequest = isByokRequest(tool, args);
  if (localSpeech && (tool === "transcribe" || (tool === "semantic_listen" && !byokRequest))) return;
  if (source === "cloud") {
    if (byokRequest && transport === "socket") throw new DapiError("unsupported", CLOUD_REFUSES_BYOK);
    return;
  }
  if (source === "byok" && byokRequest) return; // the TCP rule is runByok's
  if (source === "voicestudio-local") {
    if (byokRequest) throw new DapiError("unsupported", LOCAL_REFUSES_OTHER);
    // Embedded ASR and semantic_listen are local capabilities. They must
    // reach the renderer even though they are not Cloud jobs.
    if (tool === "transcribe" || tool === "semantic_listen") return;
    if (tool === "listen") throw new DapiError("unsupported", LOCAL_REFUSES_OTHER);
  }
  if (tool === "transcribe" && transcribeOk) return; // on-device Apple, enabled: never reaches the Cloud
  const { model, id } = args as { model?: unknown; id?: unknown };
  // On-device models never reach the Cloud, so they stay available.
  const local =
    (tool === "generate" && (LOCAL_MODEL_IDS as readonly unknown[]).includes(model)) || (tool === "job" && typeof id === "string" && isLocalJobId(id));
  if (!local && ["generate", "job", "transcribe", "listen", "semantic_listen"].includes(tool)) throw new DapiError("unsupported", BYOK_REFUSES_CLOUD);
}

export type DapiServerDeps = {
  version: string;
  /** The app's console buffer, for `logs` and `report`. */
  logs(): LogEntry[];
  /** The main window: where renderer tools run, and what `window` shows and hides. */
  window: AppWindow & RendererHost & {
    /** The project the editor last had open. */
    lastProject(): string | null;
    /** The open project whose folder `path` is in. */
    projectAround(path: string): string | null;
    /** Reports a call to the tray without pinning an editor. */
    activity(): () => void;
  };
  /** The staged docs: INSTRUCTIONS.md, their path, and the skill headers, all for every session. Null when not staged. */
  docsDir: string | null;
  /** The notes agents share. */
  notes: NoteStore;
  /** The film production harness. */
  production: ProductionApi;
  productionEnabled?(): boolean;
  /** Makes a picture small enough to answer with; without it, big ones are answered by path. */
  shrinkImage?: ShrinkImage;
  /** Told about every finished call, as `tool_called` analytics props. */
  onToolCall?(props: TrackProps): void;
  /** Runs BYOK jobs, for sessions on the private socket. */
  byok: ByokGateway;
  /** The current AI source, read at every call; Cloud when omitted. */
  aiSource?(): AiSource;
  /** BYOK mode: whether on-device transcription is on and available (Apple enabled, macOS offers it). */
  byokTranscribe?(): Promise<boolean>;
  /** Whether embedded local speech is enabled, independent of the billing source. */
  localSpeech?(): boolean;
  /** Test-only override for the per-user runtime directory the socket lives under. */
  socketRoot?: string;
  /** Channel-specific MCP port. Stable defaults to 3274, beta uses 3275. */
  mcpPort?: number;
};

/**
 * The app's MCP server: Streamable HTTP on a fixed loopback port, the URL
 * agents register and the `diffusion` CLI calls. Each client gets its own MCP
 * session over one catalog. Main-process tools run here; renderer tools are
 * forwarded over IPC and their results presented (files written, small
 * images inlined) before they go back out.
 */
export class DapiServer {
  private readonly deps: DapiServerDeps;
  private readonly renderer: RendererCalls;
  private readonly http: DapiHttpServer;
  private readonly socketHttp: DapiHttpServer;
  private socket: ByokSocketServer | null = null;
  private instructionsText: string | null = null;
  private httpReady: Promise<boolean> = Promise.resolve(false);

  constructor(deps: DapiServerDeps) {
    this.deps = deps;
    this.renderer = new RendererCalls(deps.window);
    for (const tool of tools) {
      if (tool.environment === "main" && !(tool.name in mainHandlers)) {
        throw new Error(`Main-process tool "${tool.name}" has no handler`);
      }
    }
    const port = deps.mcpPort ?? MCP_PORT;
    this.http = new DapiHttpServer({
      host: MCP_HOST,
      port,
      path: MCP_PATH,
      createSession: (query) => this.createSession("tcp", query),
    });
    // Same handler and Host allow-list; the socket's clients send the loopback Host.
    this.socketHttp = new DapiHttpServer({
      host: MCP_HOST,
      port,
      path: MCP_PATH,
      createSession: (query) => this.createSession("socket", query),
    });
  }

  /** The URL agents register. */
  get url(): string {
    return this.http.url;
  }

  start(): void {
    this.renderer.start();
    // A taken port is the one way this fails. The app is still usable
    // without agents, so it is logged, not fatal; `mcpUrl()` says so.
    this.httpReady = this.http.start().then(
      () => true,
      (error: Error) => {
        console.error(`[dapi] cannot serve MCP at ${this.url}: ${error.message}`);
        return false;
      },
    );
    if (supportsByokSocket()) void this.startSocket();
  }

  /** Agent BYOK needs this; without it BYOK is unavailable to agents and the rest of the app is unaffected. */
  private async startSocket(): Promise<void> {
    try {
      if (process.platform === "linux" && !credentialVault().storageAvailable()) {
        throw new Error("BYOK on Linux requires secure credential storage");
      }
      const socket = new ByokSocketServer({ requestHandler: this.socketHttp.listener, root: this.deps.socketRoot });
      await socket.start();
      this.socket = socket;
    } catch (error) {
      this.socket = null;
      console.error(`[dapi] cannot serve BYOK on the private socket: ${(error as Error).message}`);
    }
  }

  /** Whether agents can reach BYOK: the private socket is up. */
  get byokSocketListening(): boolean {
    return this.socket !== null;
  }

  /** Calls a renderer tool, for the gateway's own needs (`byok_import`). */
  callRenderer(tool: string, args: unknown, signal: AbortSignal = new AbortController().signal, project: string | null = null): Promise<unknown> {
    return this.renderer.call(tool, args, signal, project);
  }

  /** The HTTP URL once it is being served; null when the port could not be bound. */
  async mcpUrl(): Promise<string | null> {
    return (await this.httpReady) ? this.url : null;
  }

  stop(): void {
    this.http.stop();
    this.socketHttp.stop();
    void this.socket?.stop();
  }

  /**
   * One MCP server over the whole catalog. The docs and skills are plain files; the instructions say where.
   * The URL can say which project the session works in: `?project=` settles it, as `open` does later;
   * `?cwd=` is only where the client runs, used when that is inside an open project.
   */
  private createSession(transport: Transport, query = new URLSearchParams()): McpServer {
    this.instructionsText ??= instructions(this.deps.docsDir);
    const productionEnabled = () => this.deps.productionEnabled?.() ?? true;
    const toolEnabled = (name: string) => (name !== "production" && name !== "shot") || productionEnabled();
    const sessionInstructions = productionEnabled()
      ? this.instructionsText
      : this.instructionsText.split("\n").filter((line) => !line.includes("`skills/film-production.md`")).join("\n");
    // `name` is the machine identity, and matches the key we write into agent
    // configs; `title` is what a client shows a person.
    const session = new McpServer({ name: SERVER_NAME, title: "Orbital Studio", version: this.deps.version }, { instructions: sessionInstructions });
    const source = () => this.deps.aiSource?.() ?? "cloud";
    let opened = query.get("project");
    const cwd = query.get("cwd");
    serveCatalog(session, async (tool, args, signal) => {
      if (!toolEnabled(tool.name)) throw new DapiError("unsupported", "The film harness is off. Turn it on in Settings > Film harness.");
      const release = this.deps.window.activity();
      const startedAt = performance.now();
      // The failure's code (`not-found`, `busy`, …), never its message: messages name the user's files.
      let error: string | undefined;
      try {
        const project = opened ?? (cwd ? this.deps.window.projectAround(cwd) : null);
        const currentSource = source();
        const localSpeech = this.deps.localSpeech?.() === true;
        const apple = !localSpeech && tool.name === "transcribe" && currentSource === "byok" && (await this.deps.byokTranscribe?.()) === true;
        refuseByokMode(currentSource, tool.name, args, transport, apple, localSpeech);
        if (isByokRequest(tool.name, args)) return await this.runByok(tool.name, args as Record<string, unknown>, transport, signal, project);
        if (tool.environment === "main") return await this.runInMain(tool.name as MainToolName, args, signal, project);
        const result = await this.renderer.call(tool.name, args, signal, project);
        if (tool.name === "open") opened = (result as { dir: string }).dir;
        return result;
      } catch (thrown) {
        error = isDapiError(thrown) ? thrown.code : "error";
        throw thrown;
      } finally {
        release();
        const client = session.server.getClientVersion();
        this.deps.onToolCall?.({
          tool: tool.name,
          client: client?.name,
          client_version: client?.version,
          ok: !error,
          error,
          duration_ms: Math.round(performance.now() - startedAt),
        });
      }
    }, source, () => this.deps.byokTranscribe?.() ?? Promise.resolve(false), this.deps.shrinkImage, () => this.deps.localSpeech?.() === true, toolEnabled);
    return session;
  }

  // A BYOK request never reaches the renderer's Cloud handlers: over TCP it is
  // refused outright, on the socket it goes to the gateway.
  private async runByok(name: string, args: Record<string, unknown>, transport: Transport, signal: AbortSignal, project: string | null): Promise<GenerationResult | { entries: []; diagnostics: string[] }> {
    if (transport !== "socket") throw new DapiError("unsupported", BYOK_TCP_REFUSED);
    const { byok } = this.deps;
    if (name === "logs") return { entries: [], diagnostics: byok.diagnostics("local-agent") };
    let result;
    if (name === "generate") {
      if (!isByokProvider(args.provider)) throw new DapiError("invalid-input", "Unknown BYOK provider.");
      result = await byok.submit({
        provider: args.provider,
        args,
        source: "local-agent",
        target: () => this.renderer.call("byok_target", { output: args.output }, signal, project) as Promise<ByokTarget>,
        images: (target, spec) => readImages(args.images, target, spec),
      });
    } else {
      result = await byok.job(args.id as string, "local-agent", { cancel: args.cancel === true });
    }
    return { job: await deliver(byok, result), saveTo: null };
  }

  // As `RendererCalls` picks a window, but the folder: the session's project, the only one open, or the last.
  private sessionProject(project: string | null): string {
    const { window } = this.deps;
    const open = window.openProjects();
    const dirs = () => open.map(({ dir }) => dir).join(", ");
    if (project) {
      const shown = window.windowOf(project);
      if (open.length && !shown && !window.canReopen(project)) throw new DapiError("no-project", `${project} is not open in the editor; open now: ${dirs()}. Call \`open\` with the folder you mean first.`);
      return open.find((entry) => entry.window === shown)?.dir ?? project;
    }
    if (open.length > 1) throw new DapiError("ambiguous", `Several projects are open: ${dirs()}. Pass \`dir\`, or call \`open\` with the folder you mean.`);
    const dir = open[0]?.dir ?? window.lastProject();
    if (!dir) throw new DapiError("no-project", "No project open — run open first, or pass `dir`.");
    return dir;
  }

  private runInMain(name: MainToolName, args: unknown, signal: AbortSignal, project: string | null): Promise<unknown> {
    const ctx: MainContext = {
      signal, logs: this.deps.logs, version: this.deps.version, window: this.deps.window, notes: this.deps.notes,
      production: this.deps.production, sessionProject: () => this.sessionProject(project),
    };
    // Each handler takes its own parsed args; the map's union type cannot
    // express that pairing, so the call site widens.
    return (mainHandlers[name] as (args: unknown, ctx: MainContext) => Promise<unknown>)(args, ctx);
  }
}
