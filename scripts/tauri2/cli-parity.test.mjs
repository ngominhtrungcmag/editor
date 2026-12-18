/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compileFlags, cutoverIdentifier, identifier, smokeIdentifier } from "./launch.mjs";
import { resolveBun } from "./pinned-bun.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const caseArgs = [
  [], ["--version"], ["-V"], ["--help"], ["-h"], ["help", "context"],
  ["context"], ["ctx"], ["m", "ctx"], ["media", "sample", "clip.mp4", "--times", "0", "15f"],
  ["open", "--background"], ["open", "-b", "./project"],
  ["capture", "scene", "-t", "0", "15f", "--per-sheet", "4", "-o", "./capture"],
  ["capture", "scene", "-S"],
  ["export", "scene", "./export.mp4"], ["check", "good"], ["check", "bad"],
  ["probe", "./asset.mp4"], ["probe", "/missing/fixture.mp4"], ["probe", "https://example.test/media"],
  ["transcribe", "./asset.mp4", "-o", "./transcript.json"],
  ["grab", "clip.mp4", "-c", "2", "-a", "-s", "10f", "-e", "2", "-q", "medium", "-S", "--uncapped", "-o", "./snaps"],
  ["filmstrip", "clip.mp4", "-s", "10f", "-e", "2", "-x", "0.2", "-o", "./film.png"],
  ["film", "clip.mp4"], ["waveform", "clip.mp4", "-s", "10f", "-e", "2", "-x", "0.2", "-o", "./wave.png"],
  ["wave", "clip.mp4"], ["listen", "clip.mp4", "-p", "words", "-s", "10f", "-e", "2"],
  ["generate", "sam-2.1", '{"images":[{"path":"./ref.png"}],"prompt":"old","unknown":true}', "-p", "new", "--estimate", "--max-credits", "3", "-o", "./generated"],
  ["gen", "sam-2.1", '{"video":{"path":"./clip.mp4"}}', "-o", "library/clip"],
  ["job", "succeeded"], ["job", "failed"], ["job", "canceled", "--cancel"],
  ["logs", "-n", "8", "-l", "warning", "--since", "100", "-c", "fixture"],
  ["screenshot", "-o", "./screens"], ["screenshot"], ["window"], ["window", "show"], ["window", "hide"],
  ["report", "synthetic issue", "-b", "body", "-c", "ctx", "check scene", "--logs", "0"],
  ["issue", "synthetic issue"], ["fonts", "-f", "inter", "-p", "google", "--popular", "-w", "400", "700", "-s", "italic", "-l", "3"],
  ["capture"], ["capture", "scene", "extra"], ["capture", "scene", "--times"], ["ctx", "--unknown"], ["does-not-exist"],
  ["capture", "scene", "--per-sheet", "13"], ["capture", "scene", "--times", "bad"],
  ["capture", "scene", "--per-sheet", "3", "--separate"], ["grab", "clip.mp4", "--count", "x"],
  ["grab", "clip.mp4", "--quality", "huh"], ["sample", "clip.mp4", "--count", "102"],
  ["wave", "clip.mp4", "--start", "3", "--end", "2"], ["film", "clip.mp4", "--scale", "0"],
  ["window", "invalid"], ["report"], ["issue", "title", "--byok"],
  ["generate"], ["generate", "unknown"], ["generate", "sam-2.1", "[]"], ["generate", "sam-2.1", "{oops}"],
  ["generate", "sam-2.1", '{"path":"./missing"}', "--provider", "fal", "--estimate"],
  ["generate", "sam-2.1", '{"provider":"fal","maxCredits":null}'],
  ["probe", "mock-error.mp4"], ["probe", "mock-rpc-error.mp4"],
];
for (const command of ["open", "mcp", "context", "ctx", "capture", "export", "check", "probe", "transcribe",
  "grab", "sample", "filmstrip", "film", "waveform", "wave", "listen", "generate", "gen",
  "job", "logs", "screenshot", "window", "report", "issue", "fonts"]) {
  caseArgs.push([command, "--help"]);
}

function invoke(program, args, options) {
  return new Promise((resolve) => execFile(program, args, { ...options, timeout: 5000 }, (error, stdout, stderr) => {
    resolve({ code: error?.code ?? 0, signal: error?.signal ?? null, stdout, stderr });
  }));
}

async function proxy(program, options) {
  const child = spawn(program, ["mcp"], { ...options, stdio: ["pipe", "pipe", "pipe"] });
  const stop = setTimeout(() => child.kill(), 5000);
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (bytes) => stdout.push(bytes));
  child.stderr.on("data", (bytes) => stderr.push(bytes));
  const messages = [
    { id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fixture", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 1, method: "tools/list" },
    { id: 2, method: "tools/call", params: { name: "generate", arguments: { provider: "fal" } } },
    { id: 3, method: "tools/call", params: { name: "job", arguments: { id: "byok:fixture" } } },
    { id: 4, method: "tools/call", params: { name: "logs", arguments: { byok: true } } },
  ];
  const send = (item) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...item }) + "\n");
  const finished = once(child, "close");
  await new Promise((resolve) => {
    let received = "";
    let initialized = false;
    child.stdout.on("data", (chunk) => {
      received += chunk;
      if (!initialized && received.includes("\n")) {
        initialized = true;
        messages.slice(1).forEach(send);
      }
      if (received.split("\n").length > 5) resolve();
    });
    child.once("close", resolve);
    send(messages[0]);
  });
  child.stdin.end();
  const [code, signal] = await finished;
  clearTimeout(stop);
  return {
    code, signal, stderr: Buffer.concat(stderr).toString(),
    stdout: Buffer.concat(stdout).toString().trim().split("\n").filter(Boolean).map(JSON.parse).sort((a, b) => a.id - b.id),
  };
}

test("Rust commands match Bun across packaged identities using synthetic MCP", { skip: process.platform !== "darwin", timeout: 180_000 }, async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "orbital-cli-parity-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const auth = `Bearer ${"a".repeat(32)}`;
  let calls = [];
  const errors = [];
  let wire;
  let streamClosed;
  let rawStream;
  let directStream;
  const sessionId = "fixture-session";
  function observe(req, body) {
    wire?.push({
      method: req.method, path: req.url, body,
      authorization: req.headers.authorization,
      accept: req.headers.accept,
      protocol: req.headers["mcp-protocol-version"],
      session: req.headers["mcp-session-id"],
    });
  }
  function beginWire() {
    wire = [];
    rawStream = Promise.withResolvers();
    directStream = Promise.withResolvers();
    streamClosed = null;
  }
  function byRequest(a, b) {
    const key = ({ method, body, protocol }) =>
      JSON.stringify([method, body?.method, body?.id, body?.params?.clientInfo?.name, protocol]);
    return key(a).localeCompare(key(b));
  }
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/mcp");
      assert.equal(req.headers.authorization, auth);
      if (req.method === "GET") {
        observe(req);
        if (wire && req.headers["mcp-protocol-version"]) {
          streamClosed = once(res, "close");
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(": fixture keepalive\n\n");
          directStream.resolve();
          return;
        }
        rawStream?.resolve();
        return res.writeHead(405).end();
      }
      assert.equal(req.method, "POST");
      const bytes = [];
      for await (const chunk of req) bytes.push(chunk);
      const body = JSON.parse(Buffer.concat(bytes));
      observe(req, body);
      const { id, method, params } = body;
      if (id === undefined) return res.writeHead(202).end();
      let result;
      if (method === "initialize") {
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
      } else if (method === "ping") {
        if (wire) await directStream.promise;
        result = {};
      } else if (method === "tools/list") {
        if (wire) await rawStream.promise;
        result = { tools: [] };
      } else {
        assert.equal(method, "tools/call");
        const { name, arguments: args } = params;
        if (wire && name === "context") await directStream.promise;
        assert.ok(!(name === "generate" && "provider" in args) && !String(args.id).startsWith("byok:") && !args.byok);
        calls.push(params);
        if (args.path === "mock-rpc-error.mp4") {
          return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
            jsonrpc: "2.0", id, error: { code: -32602, message: "fixture RPC error" },
          }));
        }
        result = args.path === "mock-error.mp4"
          ? { isError: true, content: [{ type: "text", text: "fixture failed" }, { type: "text", text: "second line" }] }
          : { content: [], structuredContent: { name, response: "fixture", issues: args.id === "bad" ? [{ severity: "error" }] : [], status: args.id ?? "ok" } };
      }
      res.writeHead(200, { "content-type": "application/json",
        ...(method === "initialize" && wire ? { "mcp-session-id": sessionId } : {}),
      }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (error) {
      errors.push(error);
      res.writeHead(500).end("unexpected fixture request");
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const bun = resolveBun();
  const mismatches = [];
  for (const [mode, profile, names] of [["standard", identifier, ["orbital"]], ["cutover", cutoverIdentifier, ["diffusion", "dapi"]], ["smoke", smokeIdentifier, ["orbital-smoke"]]]) {
    const home = join(scratch, mode);
    const build = join(home, "build");
    mkdirSync(build, { recursive: true });
    const modes = mode === "standard" ? [] : [`--${mode}`];
    execFileSync(process.execPath, [join(root, "scripts/tauri2/bundle-cli.mjs"), ...modes], { cwd: build });
    const oracle = join(build, "oracle");
    execFileSync(bun, ["build", ...compileFlags, "orbital-cli.mjs", "--outfile", oracle], { cwd: build });
    const target = join(root, "rust/target");
    execFileSync("cargo", ["build", "--release", "--locked", "-p", "orbital-cli", ...(modes.length ? ["--features", mode] : [])], {
      cwd: join(root, "rust"), env: { ...process.env, CARGO_TARGET_DIR: target, MACOSX_DEPLOYMENT_TARGET: "14.0" },
    });
    const profileDir = join(home, "Library/Application Support", profile, "mcp");
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const discovery = join(profileDir, "endpoint.json");
    writeFileSync(discovery, JSON.stringify({ url, authorization: auth }), { mode: 0o600 });
    // Any unexpected attempt to start the GUI stays inside the fixture.
    writeFileSync(join(home, "open"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const options = { cwd: home, env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH}` } };
    for (const name of names) {
      const candidate = join(home, name);
      symlinkSync(resolve(target, "release/orbital-cli"), candidate);
      for (const args of caseArgs) {
        calls = [];
        const expected = await invoke(oracle, args, options);
        const expectedCalls = calls;
        calls = [];
        const actual = await invoke(candidate, args, options);
        try {
          assert.deepEqual(actual, expected);
          assert.deepEqual(calls, expectedCalls);
        } catch (error) {
          mismatches.push({ mode, name, args, expected, actual, expectedCalls, actualCalls: calls });
        }
      }
      for (const action of [
        (program) => invoke(program, ["ctx"], options),
        (program) => proxy(program, options),
      ]) {
        const runWire = async (program) => {
          beginWire();
          try {
            const result = await action(program);
            if (result.code === 0) {
              assert.ok(streamClosed, "direct GET must have opened");
              await Promise.race([
                streamClosed,
                new Promise((_, reject) => setTimeout(() => reject(new Error("direct SSE was not canceled")), 3000).unref()),
              ]);
            }
            return { result, requests: wire.sort(byRequest) };
          } finally {
            wire = undefined;
          }
        };
        const expected = await runWire(oracle);
        const actual = await runWire(candidate);
        assert.equal(expected.result.code, 0);
        assert.deepEqual(actual, expected, `${mode}/${name} MCP wire`);
      }
      chmodSync(discovery, 0o644);
      assert.deepEqual(await invoke(candidate, ["ctx"], options), await invoke(oracle, ["ctx"], options));
      chmodSync(discovery, 0o600);
    }
  }
  assert.equal(mismatches.length, 0, JSON.stringify(mismatches, null, 2));
  assert.deepEqual(errors, []);
});
