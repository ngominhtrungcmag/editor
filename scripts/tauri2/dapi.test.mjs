/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compileFlags } from "./launch.mjs";
import { resolveBun } from "./pinned-bun.mjs";

const stage = fileURLToPath(new URL("../../apps/desktop-tauri2/target/sidecars/", import.meta.url));
const entry = fileURLToPath(new URL("./dapi-oracle.ts", import.meta.url));

test("production Bun graph excludes the legacy desktop oracle", { skip: process.platform !== "darwin", timeout: 15000 }, (t) => {
  mkdirSync(stage, { recursive: true });
  const temp = mkdtempSync(join(stage, "production-graph-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const main = fileURLToPath(new URL("../../apps/desktop-tauri2/sidecar/main.ts", import.meta.url));
  const graph = join(temp, "graph.json");
  execFileSync(resolveBun(), ["build", ...compileFlags, main, "--outfile", "agent-host", `--metafile=${graph}`], { cwd: temp });
  const inputs = Object.keys(JSON.parse(readFileSync(graph, "utf8")).inputs);
  const includes = (file) => inputs.some((path) => path.endsWith(`/sidecar/${file}.ts`));
  for (const file of ["mcp", "settings", "report", "mcp-config"]) assert.equal(includes(file), false, file);
  for (const file of ["chat", "byok", "private-byok", "byok-recovery"]) assert.equal(includes(file), true, file);
});

test("compiled Bun oracle lists and invokes DAPI, denies TCP BYOK and manages isolated CLI aliases", { timeout: 15000 }, async (t) => {
  const bun = resolveBun();
  mkdirSync(stage, { recursive: true });
  const temp = mkdtempSync(join(stage, "mcp-test-"));
  const exe = join(temp, "agent-host");
  execFileSync(bun, ["build", ...compileFlags, entry, "--outfile", exe], { cwd: temp });
  const proc = spawn(exe, [], { env: {}, stdio: ["pipe", "pipe", "ignore"] });
  const exited = once(proc, "close");
  t.after(async () => {
    proc.kill();
    await exited;
    rmSync(temp, { recursive: true, force: true });
  });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const send = (data) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...data }) + "\n");
  const receive = async () => {
    const line = await lines.next();
    assert.equal(line.done, false);
    return JSON.parse(line.value);
  };
  let id = 0;
  async function request(method, params, reverse) {
    const requestId = id++;
    send({ id: requestId, method, params });
    let reply = await receive();
    while (reply.method) {
      assert.ok(reverse, "unexpected reverse call");
      send({ id: reply.id, result: await reverse(reply) });
      reply = await receive();
    }
    assert.equal(reply.id, requestId);
    assert.ok(!reply.error, reply.error?.message);
    return reply.result;
  }

  const hello = { version: 1, token: "a".repeat(64) };
  assert.deepEqual(await request("runtime.hello", hello), hello);
  const mcp = (method, params, reverse) => request("mcp.request", {
    version: "test", body: { jsonrpc: "2.0", id: 1, method, params },
  }, reverse);
  const list = await mcp("tools/list");
  assert.equal(list.status, 200);
  const baseline = JSON.parse(execFileSync(bun, ["-e", `
    import { serveCatalog } from "./apps/desktop/src/dapi/tools-session.ts";
    import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
    import { Client } from "@modelcontextprotocol/sdk/client/index.js";
    import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
    const server = new McpServer({ name: "baseline", version: "test" });
    const client = new Client({ name: "fixture", version: "test" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    serveCatalog(server, async () => null);
    await server.connect(right);
    await client.connect(left);
    console.log(JSON.stringify((await client.listTools()).tools));
    await client.close();
    await server.close();
  `], { encoding: "utf8", cwd: fileURLToPath(new URL("../../", import.meta.url)) }));
  const report = list.body.result.tools.find(({ name }) => name === "report");
  assert.match(report.description, /Only the supplied text/);
  baseline.find(({ name }) => name === "report").description = report.description;
  assert.deepEqual(list.body.result.tools, baseline);
  const call = await mcp("tools/call", { name: "window", arguments: {} }, (reverse) => {
    assert.equal(reverse.method, "dapi:call");
    assert.deepEqual(reverse.params, { tool: "window", args: {} });
    return { ok: true, data: { visible: true } };
  });
  assert.deepEqual(call.body.result.structuredContent, { visible: true });
  const denied = await mcp("tools/call", { name: "logs", arguments: { byok: true } });
  assert.equal(denied.body.result.isError, true);
  assert.match(denied.body.result.content[0].text, /BYOK is unavailable/);
  const vaultParams = { directory: temp, project: { dir: temp, id: "test-project" } };
  let credentialCalls = 0;
  const guard = ({ method, params }) => {
    assert.equal(method, "byok.credential");
    assert.deepEqual(params, { provider: "fal" });
    credentialCalls++;
    return null;
  };
  assert.deepEqual(await request("desktop.byok", {
    ...vaultParams, channel: "credentials:test", data: { provider: "fal", key: "never-forwarded" },
  }), { error: { code: "invalid-input" } });
  assert.deepEqual(await request("desktop.byok", {
    ...vaultParams, channel: "credentials:test", data: { provider: "fal" },
  }, guard), { error: { code: "no-credential" } });
  assert.equal(credentialCalls, 1);
  const boundProviders = [];
  assert.deepEqual(await request("desktop.byok", {
    ...vaultParams, channel: "byok:jobs", data: null,
  }, ({ method, params }) => {
    assert.equal(method, "byok.binding");
    assert.deepEqual(Object.keys(params), ["provider"]);
    boundProviders.push(params.provider);
    return null;
  }), { data: [] });
  assert.deepEqual(boundProviders, ["google", "fal", "elevenlabs", "openai", "runway"]);

  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(10_000)]);
  const payload = JSON.stringify({ png: png.toString("base64"), silences: [] });
  const mediaId = "12345678-1234-1234-1234-123456789abc";
  const media = await mcp("tools/call", { name: "waveform", arguments: { path: "media/voice.wav" } }, ({ params }) => {
    if (params.tool === "waveform") return { ok: true, data: { id: mediaId, size: payload.length } };
    assert.equal(params.tool, "media:read");
    assert.equal(params.args.id, mediaId);
    return { ok: true, data: payload.slice(params.args.offset, params.args.offset + 8192) };
  });
  assert.equal(media.body.result.isError, undefined, JSON.stringify(media.body.result.content));

  const preview = media.body.result.structuredContent.path;
  t.after(() => rmSync(dirname(preview), { recursive: true, force: true }));
  assert.deepEqual(readFileSync(preview), png);
  const unsafe = await mcp("tools/call", { name: "waveform", arguments: { path: "media/voice.wav", output: "/tmp/unsafe.png" } });
  assert.match(unsafe.body.result.content[0].text, /private temporary directory/);
  const malformed = await mcp("tools/call", { name: "waveform", arguments: { path: "media/voice.wav" } }, ({ params }) => ({
    ok: true, data: params.tool === "waveform" ? { id: mediaId, size: 1 } : "0",
  }));
  assert.equal(malformed.body.result.isError, true);
  const oversized = await mcp("tools/call", { name: "waveform", arguments: { path: "media/voice.wav" } }, ({ params }) => {
    assert.equal(params.tool, "waveform");
    return { ok: true, data: { id: mediaId, size: 7 * 1024 * 1024 } };
  });
  assert.match(oversized.body.result.content[0].text, /Invalid preview transfer/);
  const wrongSignature = JSON.stringify({ png: Buffer.from("not a PNG").toString("base64"), silences: [] });
  const wrongMedia = await mcp("tools/call", { name: "waveform", arguments: { path: "media/voice.wav" } }, ({ params }) => ({
    ok: true, data: params.tool === "waveform" ? { id: mediaId, size: wrongSignature.length } : wrongSignature,
  }));
  assert.match(wrongMedia.body.result.content[0].text, /Invalid preview PNG/);

  function transfer(tool, data) {
    const json = JSON.stringify(data);
    return ({ params }) => {
      if (params.tool === tool) return { ok: true, data: { id: mediaId, size: json.length } };
      assert.equal(params.tool, "media:read");
      assert.equal(params.args.id, mediaId);
      return { ok: true, data: json.slice(params.args.offset, params.args.offset + 8192) };
    };
  }
  const screenshotPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const image = await mcp("tools/call", { name: "screenshot", arguments: {} },
    transfer("screenshot", { png: screenshotPng.toString("base64") }));
  const shot = image.body.result.structuredContent;
  assert.equal(shot?.width, 1);
  assert.equal(shot.height, 1);
  t.after(() => rmSync(dirname(shot.path), { recursive: true, force: true }));
  assert.deepEqual(readFileSync(shot.path), screenshotPng);
  const badShot = await mcp("tools/call", { name: "screenshot", arguments: {} },
    transfer("screenshot", { png: png.toString("base64") }));
  assert.match(badShot.body.result.content[0].text, /Invalid screenshot PNG/);
  const diskShot = await mcp("tools/call", { name: "screenshot", arguments: { output: "/tmp/user-selected" } });
  assert.match(diskShot.body.result.content[0].text, /private temporary directory/);

  const entries = [{ ts: 2, level: "warning", message: "Renderer warning", source: "" }];
  const logs = await mcp("tools/call", { name: "logs", arguments: { tail: 1, level: "warning" } }, ({ params }) => {
    assert.deepEqual(params, { tool: "logs", args: { tail: 1, level: "warning" } });
    return { ok: true, data: { entries } };
  });
  assert.deepEqual(logs.body.result.structuredContent, { entries });

  const trackedId = "local-12345678-1234-4234-8234-123456789abc";
  const mask = { filename: "Tracking 1.mask", path: "/project/assets/fixture.mask", src: "masks/clip/Tracking 1.mask" };
  const tracked = { id: trackedId, status: "succeeded", assets: [mask] };
  const sam = await mcp("tools/call", { name: "generate", arguments: { model: "sam-2.1" } },
    transfer("generate", { job: tracked, saveTo: null }));
  assert.deepEqual(sam.body.result.structuredContent, tracked);
  const withSheet = await mcp("tools/call", { name: "job", arguments: { id: trackedId } },
    transfer("job", { job: tracked, image: screenshotPng.toString("base64") }));
  const sheet = withSheet.body.result.structuredContent;
  assert.deepEqual(sheet.assets, [mask]);
  t.after(() => rmSync(dirname(sheet.details.image), { recursive: true, force: true }));
  assert.deepEqual(readFileSync(sheet.details.image), screenshotPng);
  const repeatedSheet = await mcp("tools/call", { name: "job", arguments: { id: trackedId } },
    transfer("job", { job: tracked, image: screenshotPng.toString("base64") }));
  assert.equal(repeatedSheet.body.result.structuredContent.details.image, sheet.details.image);
  const badSheet = await mcp("tools/call", { name: "job", arguments: { id: trackedId } },
    transfer("job", { job: tracked, image: "aW52YWxpZA==" }));
  assert.deepEqual(badSheet.body.result.structuredContent, tracked);
  const remoteMask = await mcp("tools/call", { name: "job", arguments: { id: trackedId } },
    transfer("job", { job: { ...tracked, assets: [{ ...mask, url: "https://unavailable.invalid/" }] }, saveTo: null }));
  assert.match(remoteMask.body.result.content[0].text, /Invalid local model job/);

  const audio = { listen: { result: "Spoken fixture." }, transcribe: {
    segments: [{ text: "Fixture", words: [{ text: "Fixture", start: 0, end: 1 }] }],
  } };
  for (const [name, data] of Object.entries(audio)) {
    const respond = transfer(name, data);
    const result = await mcp("tools/call", { name, arguments: { path: "media/voice.wav" } }, async (reply) => {
      if (reply.params.tool === name) await new Promise((resolve) => setTimeout(resolve, 25));
      return respond(reply);
    });
    assert.equal(result.body.result.isError, undefined, JSON.stringify(result.body.result));
    const output = result.body.result.structuredContent;
    if (name === "listen") assert.deepEqual(output, data);
    else {
      t.after(() => rmSync(dirname(output.path), { recursive: true, force: true }));
      assert.deepEqual(JSON.parse(readFileSync(output.path, "utf8")), data);
    }
  }

  const exported = Buffer.concat([Buffer.from("00000018667479706d703432", "hex"), Buffer.alloc(32)]);
  const exportPayload = JSON.stringify({
    path: "/should-never-be-used", size: exported.length, bytes: exported.toString("base64"),
    config: { format: "mp4" }, width: 1280, height: 720, duration: 1,
  });
  const exportResult = await mcp("tools/call", { name: "export", arguments: { id: "scene" } }, ({ params }) => ({
    ok: true, data: params.tool === "export" ? { id: mediaId, size: exportPayload.length } : exportPayload,
  }));
  assert.equal(exportResult.body.result.isError, undefined, JSON.stringify(exportResult.body.result.content));
  const exportPath = exportResult.body.result.structuredContent.path;
  t.after(() => rmSync(dirname(exportPath), { recursive: true, force: true }));
  assert.deepEqual(readFileSync(exportPath), exported);
  const expired = await mcp("tools/call", { name: "waveform", arguments: { path: "media/voice.wav" } }, ({ params }) =>
    params.tool === "waveform" ? { ok: true, data: { id: mediaId, size: payload.length } }
      : { ok: false, error: { message: "The editor document changed before replying." } });
  assert.match(expired.body.result.content[0].text, /document changed/);
  const cloud = await mcp("tools/call", { name: "job", arguments: { id: "cloud-job" } });
  assert.match(cloud.body.result.content[0].text, /local model jobs/);

  const estimate = JSON.stringify({ credits: 0, etaSeconds: 2 });
  const local = await mcp("tools/call", { name: "generate", arguments: { model: "sam-2.1", estimate: true } }, ({ params }) => ({
    ok: true, data: params.tool === "generate" ? { id: mediaId, size: estimate.length } : estimate,
  }));
  assert.deepEqual(local.body.result.structuredContent, { credits: 0, etaSeconds: 2 });

  const settings = (channel, data = null) => request("desktop.settings", { home: temp, binary: exe, channel, data });
  const bin = join(temp, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "diffusion"), "v3 diffusion");
  writeFileSync(join(bin, "dapi"), "v3 dapi");
  writeFileSync(join(bin, "diffusion-tauri2"), "previous Tauri");
  assert.deepEqual(await settings("cli:install"), { status: "installed" });
  assert.equal((await settings("cli:status")).managed, true);
  assert.equal(realpathSync(join(bin, "orbital")), exe);
  assert.deepEqual(await settings("cli:uninstall"), { status: "removed" });
  assert.equal(readFileSync(join(bin, "diffusion"), "utf8"), "v3 diffusion");
  assert.equal(readFileSync(join(bin, "dapi"), "utf8"), "v3 dapi");
  assert.equal(readFileSync(join(bin, "diffusion-tauri2"), "utf8"), "previous Tauri");
  writeFileSync(join(bin, "orbital"), "existing");
  assert.equal((await settings("cli:install")).status, "error");
  assert.equal((await settings("cli:status")).managed, false);
  assert.deepEqual(await settings("cli:uninstall"), { status: "absent" });
  const { config: claude } = (await settings("mcp:status")).agents.find(({ id }) => id === "claude-desktop");
  mkdirSync(dirname(claude), { recursive: true });
  const v3 = { command: "/synthetic/v3/orbital-cli", args: ["mcp"] };
  const previous = { command: "/synthetic/previous/orbital-cli", args: ["mcp"] };
  const legacy = { diffusion: v3, "diffusion-tauri2": previous };
  writeFileSync(claude, JSON.stringify({ mcpServers: legacy }));
  assert.deepEqual(await settings("mcp:apply", { add: ["claude-desktop"], remove: [] }), {
    added: ["claude-desktop"], removed: [], failures: [],
  });
  assert.equal((await settings("mcp:status")).agents.find((agent) => agent.id === "claude-desktop").connected, true);
  assert.deepEqual(await settings("mcp:apply", { add: [], remove: ["claude-desktop"] }), {
    added: [], removed: ["claude-desktop"], failures: [],
  });
  assert.deepEqual(JSON.parse(readFileSync(claude)).mcpServers, legacy);
  const moreAgents = ["antigravity", "windsurf", "opencode2", "codex"];
  const { config: codex } = (await settings("mcp:status")).agents.find(({ id }) => id === "codex");
  mkdirSync(dirname(codex), { recursive: true });
  const v3Toml = '[mcp_servers.diffusion]\ncommand = "/synthetic/v3/orbital-cli"\nargs = ["mcp"]\n';
  writeFileSync(codex, v3Toml);
  assert.deepEqual((await settings("mcp:apply", { add: moreAgents, remove: [] })).added, moreAgents);
  const configured = (await settings("mcp:status")).agents.filter((agent) => moreAgents.includes(agent.id));
  assert.equal(configured.filter((agent) => agent.connected).length, moreAgents.length);
  const openCode = configured.find((agent) => agent.id === "opencode2");
  assert.deepEqual(JSON.parse(readFileSync(openCode.config)).mcp.servers.orbital, { type: "local", command: [exe, "mcp"] });
  assert.deepEqual((await settings("mcp:apply", { add: [], remove: moreAgents })).removed, moreAgents);
  assert.deepEqual(JSON.parse(readFileSync(openCode.config)).mcp.servers, {});
  assert.equal(readFileSync(codex, "utf8"), v3Toml);
  await request("runtime.shutdown", null);
  assert.equal((await exited)[0], 0);
  assert.throws(() => readFileSync(sheet.details.image), { code: "ENOENT" });
});

test("compiled Orbital CLI selects its own discovery profile and propagates renderer errors", { timeout: 30000 }, async (t) => {
  const bun = resolveBun();
  mkdirSync(stage, { recursive: true });
  const home = mkdtempSync(join(stage, "cli-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cli = join(home, "orbital-cli");
  execFileSync(process.execPath, [fileURLToPath(new URL("./bundle-cli.mjs", import.meta.url))], { cwd: home });
  const auth = `Bearer ${"a".repeat(32)}`;
  const url = "http://127.0.0.1:32123/mcp";
  const callLog = join(home, "calls.jsonl");
  writeFileSync(join(home, "fixture.mjs"), `
    import { appendFileSync } from "node:fs";
    globalThis.fetch = async (url, init) => {
      const request = new Request(url, init);
      if (request.url !== ${JSON.stringify(url)} ||
          request.headers.get("authorization") !== ${JSON.stringify(auth)}) {
        throw new Error("Unexpected mock transport endpoint");
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = await request.json();
      if (id === undefined) return new Response(null, { status: 202 });
      let result;
      if (method === "initialize") {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
      } else if (method === "ping") {
        result = {};
      } else {
        if (method !== "tools/call" || !["open", "waveform"].includes(params.name)) throw new Error("Unexpected tool call");
        appendFileSync(${JSON.stringify(callLog)}, JSON.stringify(params) + "\\n");
        const dir = params.arguments.dir;
        if (params.name === "waveform") {
          result = { structuredContent: { path: "/fixture/preview.png", silences: [] }, content: [] };
        } else {
          result = dir === ${JSON.stringify(home)}
            ? { structuredContent: { id: "fixture", name: "Fixture", dir }, content: [] }
            : { isError: true, content: [{ type: "text", text: "Project access was declined." }] };
        }
      }
      return Response.json({ jsonrpc: "2.0", id, result });
    };
    await import("./orbital-cli.mjs");
  `);
  execFileSync(bun, ["build", ...compileFlags, "fixture.mjs", "--outfile", cli], { cwd: home });
  const discovery = join(home, "Library/Application Support/studio.orbital.editor/mcp");
  mkdirSync(discovery, { recursive: true, mode: 0o700 });
  writeFileSync(join(discovery, "endpoint.json"), JSON.stringify({
    url, authorization: auth,
  }), { mode: 0o600 });
  const env = { ...process.env, HOME: home };
  writeFileSync(join(home, "voice.wav"), "fixture");
  const executable = join(home, "orbital");
  symlinkSync(cli, executable);
  const run = (...args) => promisify(execFile)(executable, args, { env, cwd: home });
  assert.match((await run("--help")).stdout, /Usage: orbital .*The Orbital Studio CLI/s);
  assert.deepEqual(JSON.parse((await run("open", "--background", home)).stdout), { id: "fixture", name: "Fixture", dir: home });
  await assert.rejects(run("open", "--background", join(home, "denied")), { code: 1, stderr: /Project access was declined/ });
  assert.deepEqual(JSON.parse((await run("waveform", "./voice.wav")).stdout), { path: "/fixture/preview.png", silences: [] });
  const previous = join(home, "Library/Application Support/studio.diffusion.orbital.tauri2/mcp");
  mkdirSync(previous, { recursive: true, mode: 0o700 });
  renameSync(join(discovery, "endpoint.json"), join(previous, "endpoint.json"));
  for (const id of ["studio.diffusion.editor", "studio.orbital.editor.smoke"]) {
    const legacy = join(home, "Library/Application Support", id, "mcp");
    mkdirSync(legacy, { recursive: true, mode: 0o700 });
    writeFileSync(join(legacy, "endpoint.json"), JSON.stringify({ url, authorization: auth }), { mode: 0o600 });
  }
  await assert.rejects(run("waveform", "./voice.wav"), { code: 1, stderr: /Orbital Studio is not running/ });
  const calls = readFileSync(callLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const expected = [
    { name: "open", arguments: { dir: home } },
    { name: "open", arguments: { dir: join(home, "denied") } },
    { name: "waveform", arguments: { path: "voice.wav" } },
  ];
  assert.deepEqual(calls, expected);

  const launcher = join(home, "open");
  const launchLog = join(home, "open.log");
  writeFileSync(launcher, `#!/bin/sh
printf '%s\\n' "$@" > "$ORBITAL_TEST_LAUNCH"
exec /bin/cp -p "$ORBITAL_TEST_ENDPOINT" "$ORBITAL_TEST_DISCOVERY"
`, { mode: 0o700 });
  const proxy = spawn(executable, ["mcp"], {
    cwd: home,
    env: { ...env, PATH: `${home}:${env.PATH}`, ORBITAL_TEST_LAUNCH: launchLog,
      ORBITAL_TEST_ENDPOINT: join(previous, "endpoint.json"), ORBITAL_TEST_DISCOVERY: join(discovery, "endpoint.json") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = once(proxy, "close");
  t.after(async () => {
    proxy.kill();
    await exited;
  });
  const diagnostics = [];
  proxy.stderr.on("data", (data) => diagnostics.push(data));
  const responses = createInterface({ input: proxy.stdout })[Symbol.asyncIterator]();
  proxy.stdin.write(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  }) + "\n");
  const response = await responses.next();
  assert.equal(response.done, false, Buffer.concat(diagnostics).toString());
  assert.equal(JSON.parse(response.value).result.serverInfo.name, "fixture");
  assert.equal(readFileSync(launchLog, "utf8"), "-g\n-b\nstudio.orbital.editor\n--args\n--hidden\n");
  proxy.stdin.end();
  assert.deepEqual(await exited, [0, null]);
});
