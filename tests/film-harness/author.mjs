// SPDX-License-Identifier: MPL-2.0

import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { appendFile, copyFile, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { hydrateEnv, resolveBinary, resolveClaudeExecutable } from "../../packages/agent-chat/src/host/env.ts";

export const ARMS = ["no-harness", "skill-only", "visual-feedback", "complete"];
const skill = new URL("../../docs/skills/film-production.md", import.meta.url);
const exec = promisify(execFile);
const authorPrompt = "Repair this Orbital Studio project in place so the rendered result meets the contract in BRIEF.json. Keep the creative intent and all shot requirements unchanged. Edit the source, not the brief. Verify your work with the capabilities available in this session. Stop when the requested repair is complete, and report what changed and what you actually verified.";
const tokenFields = (...values) => values.every(Number.isFinite) ? values.reduce((sum, n) => sum + n, 0) : null;
const pngOutput = bytes => ({ type: "image", mimeType: "image/png", data: bytes.toString("base64") });
const textOutput = result => ({ type: "text", text: JSON.stringify(result) });

export function authorUsage(provider, events) {
  if (provider === "opencode") {
    const steps = events.filter(event => event.type === "step_finish").map(event => event.part);
    if (!steps.length) return { tokens: null, usage: null, costUsd: null };
    const usage = {
      inputTokens: tokenFields(...steps.map(step => step?.tokens?.input)),
      outputTokens: tokenFields(...steps.map(step => step?.tokens?.output)),
      cachedInputTokens: tokenFields(...steps.map(step => step?.tokens?.cache?.read)),
      cacheCreationInputTokens: tokenFields(...steps.map(step => step?.tokens?.cache?.write)),
      reasoningTokens: tokenFields(...steps.map(step => step?.tokens?.reasoning)),
    };
    const cost = tokenFields(...steps.map(step => step?.cost));
    return { tokens: tokenFields(usage.inputTokens, usage.outputTokens, usage.cachedInputTokens, usage.cacheCreationInputTokens), usage, costUsd: cost > 0 ? cost : null };
  }
  if (provider === "codex") {
    const completed = events.filter(event => event.type === "turn.completed");
    if (!completed.length || completed.some(event => !event.usage)) return { tokens: null, usage: null, costUsd: null };
    const sum = key => tokenFields(...completed.map(event => event.usage[key]));
    const usage = { inputTokens: sum("input_tokens"), cachedInputTokens: sum("cached_input_tokens"), outputTokens: sum("output_tokens") };
    return { tokens: tokenFields(usage.inputTokens, usage.outputTokens), usage, costUsd: null };
  }
  const result = events.findLast(event => event.type === "result");
  const usage = result?.usage;
  return {
    tokens: usage ? tokenFields(usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens, usage.output_tokens) : null,
    usage: usage ? { inputTokens: usage.input_tokens, cacheCreationInputTokens: usage.cache_creation_input_tokens, cachedInputTokens: usage.cache_read_input_tokens, outputTokens: usage.output_tokens } : null,
    costUsd: Number.isFinite(result?.total_cost_usd) ? result.total_cost_usd : null,
  };
}

// What the agent did and said, from Claude's stream: its MCP calls in order and its last words.
export function authorTrace(events) {
  const blocks = events.flatMap(event => Array.isArray(event.message?.content) ? event.message.content : []);
  const failed = new Set(blocks.filter(block => block.type === "tool_result" && block.is_error).map(block => block.tool_use_id));
  const result = events.findLast(event => event.type === "result");
  return {
    calls: blocks.filter(block => block.type === "tool_use" && block.name.startsWith("mcp__"))
      .map(({ id, name, input }) => ({ tool: name.replace(/^mcp__film__/, ""), input, failed: failed.has(id) })),
    denied: result?.permission_denials?.map(item => item.tool_name) ?? [],
    turns: result?.num_turns ?? null,
    finalText: result?.result ?? null,
  };
}

// The app's own MCP tools each arm may call; arms not listed get no MCP server.
const appTools = { complete: ["production", "shot"], "visual-feedback": ["check", "capture"] };

export async function toolsFor({ arm, client, dir, plan, signal, record }) {
  if (arm === "skill-only" || arm === "no-harness") return null;
  const scenes = new Set(plan.shots.map(shot => shot.scene));
  const shots = new Set(plan.shots.map(shot => shot.id));
  const sceneId = z.string().refine(id => scenes.has(id), "Scene is outside this fixture's plan");
  const shotId = z.string().refine(id => shots.has(id), "Shot is outside this fixture's plan");
  function registerTools(mcp) {
    function tool(name, description, inputSchema, callback) {
      mcp.registerTool(name, { description, inputSchema }, async args => {
        signal.throwIfAborted();
        await record({ type: "tool.started", name, args });
        try {
          const result = await callback(args);
          signal.throwIfAborted();
          const { images = [], ...details } = result;
          await record({ type: "tool.completed", name, args, result: details, images: images.map(image => ({ timecode: image.timecode })) });
          return { content: [textOutput({ ...details, images: images.map(image => ({ timecode: image.timecode })) }), ...await Promise.all(images.map(async image => pngOutput(await readFile(image.path))))] };
        } catch (error) {
          await record({ type: "tool.failed", name, args, error: error.message });
          return { isError: true, content: [textOutput({ error: error.message })] };
        }
      });
    }
    if (arm === "visual-feedback") {
      tool("check", "Run the editor's structural check on a fixture scene.", { id: sceneId }, async ({ id }) => client.visual("check", { id }, dir));
      tool("capture", "See rendered frames of this fixture in the editor. Pass up to six timecodes, e.g. 60f.", { id: sceneId, times: z.array(z.string()).min(1).max(6) }, async ({ id, times }) => client.visual("capture", { id, times, separate: true }, dir));
      return;
    }
    tool("production", "Read the current trusted film production status. The plan is already approved for this benchmark.", { operation: z.literal("status") }, () => client.production({ operation: "status", dir }));
    tool("shot", "Render, review, or get a measured repair brief for a shot of the current film. Review runs the independent reviewer; it does not accept your verdict.",
      { operation: z.enum(["render", "review", "brief"]), shotId }, async args => {
        const result = await client.shot({ ...args, dir });
        if (args.operation !== "render" || !result.images?.length) return result;
        const planned = plan.shots.find(shot => shot.id === args.shotId);
        const keyframes = new Set(planned.keyframes.map(frame => `${frame}f`));
        for (const index of [0, Math.floor(result.images.length / 2), result.images.length - 1]) keyframes.add(result.images[index].timecode);
        return { ...result, images: result.images.filter(image => keyframes.has(image.timecode)).slice(0, 6), sampleNotice: "Shown: up to six key frames. The independent reviewer sees the evidence the app selected." };
      });
  }
  const route = `/mcp/${randomBytes(24).toString("hex")}`;
  const server = createServer(async (req, res) => {
    if (req.url !== route || req.headers.host !== `127.0.0.1:${server.address().port}`) {
      res.writeHead(404).end();
      return;
    }
    const mcp = new McpServer({ name: "orbital-film-benchmark", version: "1" });
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.once("close", () => { void mcp.close(); });
    try {
      registerTools(mcp);
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end(error.message);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}${route}`,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

async function configureInstructions(dir, arm) {
  await writeFile(join(dir, "BRIEF.json"), `${JSON.stringify(arm.plan, null, 2)}\n`, { flag: "wx" });
  const location = join(dir, "FILM-PRODUCTION.md");
  const skillInstruction = arm.name === "no-harness" ? "" : "Read FILM-PRODUCTION.md as the normal Orbital film-production guide before working. The benchmark exposes only the tools registered in this session; skip steps requiring unavailable tools. The plan in BRIEF.json is authoritative and a benchmark operator handles any plan approval.\n";
  if (skillInstruction) await copyFile(skill, location);
  const production = arm.name === "complete" ? "This project already has a film production and its plan is approved: continue it until the app reports every shot APPROVED, or stop if the app holds a shot.\n" : "";
  const instructions = "Work only in this temporary project. Do not access other projects, model settings or credentials, personal files, the installed editor, or other services. Do not seek benchmark answers or variants. Do not modify BRIEF.json or instructions. Keep changes in the scene source. Do not launch any external agents.\n" + skillInstruction + production;
  for (const name of ["AGENTS.md", "CLAUDE.md"]) await writeFile(join(dir, name), instructions, { flag: "wx" });
  return instructions;
}

export function commandLine({ harness, model, effort, url, arm, instructions, images, server }) {
  if (harness === "opencode") return ["run", ...(server ? ["--server", server] : ["--standalone"]), "--archived", "--format", "json", "--model", `${model}#${effort}`];
  if (harness === "claude") {
    // The user's sign-in comes from their normal HOME, so everything else is shut off by flag.
    const allowed = url ? appTools[arm].map(name => `mcp__film__${name}`) : [];
    return ["--print", "--output-format", "stream-json", "--verbose", "--model", model, "--effort", effort, "--max-turns", "40",
      "--no-session-persistence", "--restricted", "--disable-slash-commands", "--permission-mode", "acceptEdits", "--permission-prompts", "none",
      "--setting-sources", "", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}', "--append-system-prompt", instructions,
      "--tools", "Read,Edit,Write,Glob,Grep", ...(allowed.length ? ["--allowedTools", ...allowed] : []),
      ...(url && images ? ["--add-dir", images] : []),
      "--mcp-config", JSON.stringify({ mcpServers: url ? { film: { type: "http", url } } : {} })];
  }
  return ["--standalone", "-a", "never", "exec", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--no-subagents", "--no-read-memories", "--web-search", "disabled", "--skip-git-repo-check",
    "--sandbox", "workspace-write", "--json", "--model", model, "--effort", effort,
    ...(url ? ["-c", "mcp.film.type=remote", "-c", `mcp.film.url=${JSON.stringify(url)}`, "-c", "mcp.film.enabled=true"] : []), "-"];
}

async function configureOpenCode(home, { configPath, model, arm, url }) {
  const providerId = model.split("/")[0];
  const source = configPath ? JSON.parse(await readFile(configPath, "utf8")) : {};
  const providerConfig = source.providers?.[providerId];
  const legacyProviderConfig = source.provider?.[providerId];
  const allow = (action, resource = "*") => ({ action, resource, effect: "allow" });
  const config = {
    ...(providerConfig && { providers: { [providerId]: providerConfig } }),
    ...(legacyProviderConfig && { provider: { [providerId]: legacyProviderConfig } }),
    permissions: [
      { action: "*", resource: "*", effect: "deny" },
      allow("read"), allow("glob"), allow("grep"), allow("edit", "index.tsx"),
      ...(url ? appTools[arm].map(name => allow(`film_${name}`)) : []),
    ],
  };
  const configDir = join(home, "opencode");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(join(configDir, "opencode.json"), JSON.stringify(config), { mode: 0o600 });
}

async function startOpenCode({ binary, dir, env, signal, url }) {
  // Register the arm's server in the isolated runtime: OpenCode v2.7 does not
  // activate the configured MCP server in this fresh CLI location.
  const password = randomBytes(24).toString("hex");
  env.OPENCODE_PASSWORD = password;
  const startup = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: dir, env, stdio: ["ignore", "pipe", "ignore"] });
  const exit = once(child, "close").catch(() => []);
  const address = once(child.stdout, "data", { signal: startup }).then(([chunk]) => chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]);
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
  };
  try {
    const server = await Promise.race([address, exit.then(() => null)]);
    if (!server) throw new Error("OpenCode's private service did not start");
    const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" };
    const request = async (path, method, body) => {
      const target = new URL(path, server);
      target.searchParams.set("location[directory]", dir);
      const response = await fetch(target, { method, headers, body: JSON.stringify(body), signal: startup });
      if (!response.ok) throw new Error(`OpenCode MCP setup failed (${response.status})`);
      return response;
    };
    await request("/api/experimental/mcp/film", "PUT", { config: { type: "remote", url, oauth: false, codemode: false, protocol: "legacy" } });
    await request("/api/experimental/mcp/film/connect", "POST");
    const { data } = await (await request("/api/mcp", "GET")).json();
    const status = data.find(entry => entry.name === "film")?.status;
    if (status?.status !== "connected") throw new Error(`OpenCode film MCP did not connect: ${status?.error ?? status?.status ?? "missing"}`);
    return { server, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function runCli({ binary, dir, env, signal, record, ...options }) {
  const { harness } = options;
  const events = [];
  let stderr = "";
  const child = spawn(binary, commandLine(options), { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const abort = () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); };
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const exit = once(child, "close").catch(error => [null, error.message]);
  child.stdin.on("error", () => {});
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-12_000); });
  child.stdin.end(authorPrompt);
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      let event;
      try { event = JSON.parse(line); }
      catch { await record({ type: "cli.output", line }); continue; }
      events.push(event);
      // Do not log provider bootstrap data, including configuration and MCP server URLs.
      if (event.type === "system" && event.subtype === "init") await record({ type: "system.init", model: event.model, version: event.claude_code_version,
        tools: event.tools, mcpServers: event.mcp_servers?.map(({ name, status }) => ({ name, status })), plugins: event.plugins?.map(({ name }) => name), skills: event.skills, memoryPaths: event.memory_paths });
      else await record(event);
    }
    const [exitCode, exitSignal] = await exit;
    const usage = authorUsage(harness, events);
    const result = events.findLast(event => ["result", "turn.failed", "turn.completed", "step_finish"].includes(event.type));
    const cliError = harness === "opencode" && events.findLast(event => event.type === "error");
    const observedModel = events.find(event => event.type === "system" && event.subtype === "init")?.model
      ?? events.find(event => event.type === "assistant")?.message?.model ?? null;
    const failed = cliError || result?.is_error || result?.type === "turn.failed" || exitCode !== 0 || !result;
    return { ...usage, ...(harness === "claude" ? authorTrace(events) : {}), exitCode, exitSignal, observedModel, status: signal.aborted ? "timeout" : failed ? "failed" : "completed",
      error: signal.aborted ? "Author time limit expired" : failed ? cliError?.error?.data?.message ?? result?.error?.message ?? result?.errors?.join("; ") ?? (stderr.trim() || "CLI returned no successful turn") : null };
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
    await exit;
  }
}

export function provider(arm, client, {
  harness = process.env.FILM_BENCH_AUTHOR ?? "claude", model = process.env.FILM_BENCH_MODEL,
  effort = process.env.FILM_BENCH_EFFORT ?? "low", timeoutMs = Number(process.env.FILM_BENCH_TIMEOUT_MS ?? 600_000),
  cliHome = process.env.FILM_BENCH_CLI_HOME,
  openCodeConfig = process.env.FILM_BENCH_OPENCODE_CONFIG,
} = {}) {
  if (!ARMS.includes(arm)) throw new Error(`Unknown author arm: ${arm}`);
  if (!["claude", "codex", "opencode"].includes(harness) || !model) throw new Error("Set FILM_BENCH_AUTHOR to claude, codex or opencode and FILM_BENCH_MODEL to a fixed model");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("FILM_BENCH_TIMEOUT_MS must be a positive integer");
  return async ({ dir, plan, output }) => {
    const started = performance.now();
    const signal = AbortSignal.timeout(timeoutMs);
    const eventsPath = output && join(output, "author.jsonl");
    const fileHome = output && join(output, "home");
    if (!output) throw new Error("Author needs a raw run output directory");
    await mkdir(output, { recursive: true });
    const record = event => appendFile(eventsPath, `${JSON.stringify(event)}\n`);
    const meta = { harness, model, effort, arm, timeoutMs };
    let tools, service, version, result;
    await record({ type: "benchmark.started", ...meta, prompt: authorPrompt });
    if (process.platform === "win32" && harness === "claude") throw new Error("Claude author requires a native executable on this platform");
    try {
      const hydrated = await hydrateEnv();
      const binary = (harness === "opencode" && process.env.FILM_BENCH_OPENCODE) || resolveBinary(harness, hydrated);
      if (!binary) throw new Error(`${harness} CLI is not installed`);
      const resolved = harness === "claude" ? resolveClaudeExecutable(binary) : binary;
      await mkdir(fileHome, { mode: 0o700 });
      const env = Object.fromEntries(Object.entries(hydrated.env).filter(([key]) => !/^(?:CLAUDE|ORBITAL_|MCP_|CODEX_|OPENCODE)/.test(key)));
      const home = resolve(fileHome);
      if (harness === "claude") Object.assign(env, { HOME: cliHome ?? homedir(), TMPDIR: home, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
      else Object.assign(env, { HOME: home, TMPDIR: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home });
      if (harness === "codex") {
        const config = join(home, ".codex");
        await mkdir(config, { mode: 0o700 });
        if (cliHome) await symlink(join(cliHome, ".codex", "auth.json"), join(config, "auth.json"), "file");
        env.CODEX_HOME = config;
      }
      ({ stdout: version } = await exec(resolved, ["--version"], { cwd: dir, env, signal }));
      const instructions = await configureInstructions(dir, { name: arm, plan });
      // Claude talks to the app's own MCP server; the other CLIs cannot be held to two tools there, so they get the proxy.
      if (harness !== "claude") tools = await toolsFor({ arm, client, dir, plan, signal, record });
      else if (appTools[arm] && !client.url) throw new Error("The client has no app MCP URL");
      const url = harness !== "claude" ? tools?.url : appTools[arm] && `${client.url}?project=${encodeURIComponent(dir)}`;
      if (harness === "opencode") {
        await configureOpenCode(home, { configPath: openCodeConfig, model, arm, url });
        env.PWD = dir;
        if (url) service = await startOpenCode({ binary: resolved, dir, env, signal, url });
      }
      // shot render returns picture paths in the isolated app's temporary folder.
      result = await runCli({ harness, binary: resolved, model, effort, url, arm, instructions, images: client.dir && join(client.dir, "tmp"), dir, env, signal, record, server: service?.server });
    } catch (error) {
      result = { status: signal.aborted ? "timeout" : "failed", error: error.message, tokens: null, usage: null, costUsd: null };
    } finally {
      await service?.close();
      await tools?.close();
      await rm(fileHome, { recursive: true, force: true });
    }
    const ended = { ...meta, ...result, version: version?.trim() ?? null, seconds: (performance.now() - started) / 1000, events: "author.jsonl" };
    await record({ type: "benchmark.finished", ...ended });
    return ended;
  };
}
