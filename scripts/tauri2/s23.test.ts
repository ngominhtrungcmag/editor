/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, test } from "bun:test";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { MCP_PATH } from "@diffusionstudio/dapi";
import { byokSocketPaths } from "@diffusionstudio/dapi/byok-socket";
import { mcpInstructions } from "../../apps/desktop-tauri2/sidecar/mcp-docs";
import { clearPreviews, mcpRequest } from "../../apps/desktop-tauri2/sidecar/mcp";
import { listenByok } from "../../apps/desktop-tauri2/sidecar/private-byok";
import { reportIssue } from "../../apps/desktop-tauri2/sidecar/report";

const mediaId = "12345678-1234-4234-8234-123456789abc";
const init = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", clientInfo: { name: "fixture", version: "1" }, capabilities: {} },
};
const unavailable = async () => { throw new Error("Unexpected renderer call"); };
type CallHost = Parameters<typeof mcpRequest>[1];
const call = (name: string, args: unknown, host: CallHost = unavailable, report?: typeof reportIssue) =>
  mcpRequest({ version: "fixture", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } }, host, report);

function transfer(tool: string, data: unknown) {
  const json = JSON.stringify(data);
  let offset = 0;
  return {
    json,
    host: async (method: string, params: unknown) => {
      expect(method).toBe("dapi:call");
      const { tool: name, args } = params as { tool: string; args: { id: string; offset: number; path: string } };
      if (name === tool) {
        expect(args.path).toBe("media/voice.wav");
        return { ok: true, data: { id: mediaId, size: json.length } };
      }
      expect(name).toBe("media:read");
      expect(args).toEqual({ id: mediaId, offset });
      let end = Math.min(json.length, offset + 8192);
      const last = json.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
      const chunk = json.slice(offset, end);
      offset += chunk.length;
      return { ok: true, data: chunk };
    },
  };
}

test("resolves repo docs and executable-relative bundle docs, with a safe fallback", async () => {
  expect(mcpInstructions()).toContain(join(import.meta.dir, "../../docs"));
  const root = await mkdtemp("/private/tmp/s23-docs-");
  try {
    const contents = join(root, "Orbital.app", "Contents");
    const exe = join(contents, "MacOS", "orbital-agent-host");
    const docs = join(contents, "Resources", "docs");
    expect(mcpInstructions(exe)).toContain("The tools are the whole API");
    expect(mcpInstructions(exe)).not.toContain(root);
    await mkdir(docs, { recursive: true });
    await writeFile(join(docs, "INSTRUCTIONS.md"), "Bundle fixture");
    expect(mcpInstructions(exe)).toContain("Bundle fixture");
    expect(mcpInstructions(exe)).toContain(docs);
    await rm(join(docs, "INSTRUCTIONS.md"));
    const outside = join(root, "outside");
    await writeFile(outside, "Outside fixture");
    await symlink(outside, join(docs, "INSTRUCTIONS.md"));
    expect(mcpInstructions(exe)).not.toContain("Outside fixture");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ships only public MCP resources at their bundle-relative paths", async () => {
  const app = resolve(import.meta.dir, "../../apps/desktop-tauri2");
  const config = JSON.parse(await readFile(join(app, "tauri.conf.json"), "utf8"));
  const resources = Object.entries(config.bundle.resources as Record<string, string>);
  const targets = new Set(resources.map(([, target]) => target));
  expect(targets.size).toBe(resources.length);
  for (const required of [
    "INSTRUCTIONS.md", "skills/editor.md", "reference/tools/README.md",
    "examples/01-basics.tsx", "guides/walkthroughs/talking-head.md", "brand/README.md",
    "brand/assets/components/tokens.ts",
  ]) {
    expect(targets.has(`docs/${required}`)).toBe(true);
  }
  const root = await mkdtemp("/private/tmp/s23-resources-");
  try {
    const contents = join(root, "Orbital.app", "Contents");
    const bundle = join(contents, "Resources");
    for (const [source, target] of resources) {
      expect(target).toMatch(/^docs\/(?:INSTRUCTIONS\.md|(?:skills|reference|examples|guides|brand)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:md|tsx?|json))$/);
      expect(source).toBe(`../../${target}`);
      const input = resolve(app, source);
      expect((await lstat(input)).isFile()).toBe(true);
      const output = join(bundle, target);
      await mkdir(dirname(output), { recursive: true });
      await copyFile(input, output);
    }
    const instructions = mcpInstructions(join(contents, "MacOS", "orbital-agent-host"));
    expect(instructions).toContain(join(bundle, "docs"));
    expect(instructions).not.toContain(resolve(app, "../../docs"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("private MCP Unix socket returns docs and rejects browser origins and audio tools", async () => {
  const root = await mkdtemp("/private/tmp/s23-");
  let host: Awaited<ReturnType<typeof listenByok>> | undefined;
  const post = (message: unknown, headers = {}) => new Promise<{ status: number; session?: string; text: string }>((resolve, reject) => {
    const body = JSON.stringify(message);
    const req = request({ socketPath: byokSocketPaths(root).socket, path: MCP_PATH, method: "POST", headers: {
      host: "localhost", accept: "application/json, text/event-stream", "content-type": "application/json",
      "content-length": Buffer.byteLength(body), ...headers,
    } }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, session: res.headers["mcp-session-id"] as string, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
  try {
    host = await listenByok({ path: join(root, "unused"), token: "a".repeat(64), version: "fixture" }, root);
    expect((await post(init, { origin: "https://example.invalid" })).status).toBe(403);
    const result = await post(init);
    expect(result.status).toBe(200);
    expect(result.session).toBeTruthy();
    expect(result.text).toContain(JSON.stringify(mcpInstructions()));
    const headers = { "mcp-session-id": result.session, "mcp-protocol-version": "2025-06-18" };
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers)).status).toBe(202);
    for (const name of ["transcribe", "listen", "report"]) {
      const args = name === "report" ? { title: "Fixture" } : { path: "media/voice.wav" };
      const denied = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, headers);
      expect(denied.text).toContain("without Cloud fallback");
    }
  } finally {
    await host?.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("writes a validated multi-chunk transcript privately, returning only its path and counts", async () => {
  const fixture = { segments: [{ text: "音声".repeat(10000), words: [{ text: "音", start: 0, end: 1 }] }] };
  const upload = transfer("transcribe", fixture);
  const reply = await call("transcribe", { path: "media/voice.wav" }, upload.host);
  expect(reply.body.result.isError, JSON.stringify(reply.body)).toBeUndefined();
  const { path, segments, words } = reply.body.result.structuredContent;
  expect(typeof path).toBe("string");
  try {
    expect({ segments, words }).toEqual({ segments: 1, words: 1 });
    expect(await readFile(path, "utf8")).toBe(upload.json);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(48 * 1024);
  } finally {
    await rm(dirname(path), { recursive: true, force: true });
  }
});

test("rejects user output, invalid transcript data, bad chunks and oversized transfers", async () => {
  const args = { path: "media/voice.wav" };
  const output = await call("transcribe", { ...args, output: "/tmp/user-selected" });
  expect(output.body.result.content[0].text).toContain("private temporary directory");
  const invalid = await call("transcribe", args, transfer("transcribe", { segments: [{ words: 0 }] }).host);
  expect(invalid.body.result.content[0].text).toContain("Invalid transcript data");
  const short = await call("listen", args, async (_method, params) => ({
    ok: true, data: (params as { tool: string }).tool === "listen" ? { id: mediaId, size: 8192 } : "short",
  }));
  expect(short.body.result.content[0].text).toContain("Invalid preview chunk");
  const large = await call("transcribe", args, async (_method, params) => {
    expect((params as { tool: string }).tool).toBe("transcribe");
    return { ok: true, data: { id: mediaId, size: 4 * 1024 * 1024 + 1 } };
  });
  expect(large.body.result.content[0].text).toContain("4 MiB");
  const unicode = await call("listen", args, transfer("listen", { result: "音".repeat(1_400_000) }).host);
  expect(unicode.body.result.content[0].text).toContain("4 MiB");
});

test("listen returns a chunked audio analysis or an explicit response-limit error", async () => {
  const args = { path: "media/voice.wav", start: 1, end: 2 };
  const fixture = { result: "a".repeat(8191 - '{"result":"'.length) + "😀音", start: 1, end: 2 };
  const reply = await call("listen", args, transfer("listen", fixture).host);
  expect(reply.body.result.structuredContent).toEqual(fixture);
  const oversize = await call("listen", args, transfer("listen", { result: "a".repeat(26000) }).host);
  expect(oversize.body.result).toMatchObject({ isError: true });
  expect(oversize.body.result.content[0].text).toContain("48 KiB");
  expect(Buffer.byteLength(JSON.stringify(oversize))).toBeLessThan(48 * 1024);
  const unavailable = await call("listen", args, async () => ({ ok: false, error: { message: "Cloud is disabled." } }));
  expect(unavailable.body.result.content[0].text).toBe("Cloud is disabled.");
});

test("SAM reuses only a matching saved contact sheet for the same job", async () => {
  const id = "local-12345678-1234-4234-8234-123456789abc";
  const mask = { filename: "Tracking 1.mask", path: "/project/assets/fixture.mask", src: "masks/clip/Tracking 1.mask" };
  const job = { id, status: "succeeded", assets: [mask] };
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  const upload = async (image: string, jobId = id, replyId = jobId) => {
    const payload = JSON.stringify({ job: { ...job, id: replyId }, image });
    return (await call("job", { id: jobId }, async (_method, input) => {
      const { tool, args } = input as { tool: string; args: { offset: number } };
      return { ok: true, data: tool === "job"
        ? { id: mediaId, size: payload.length }
        : payload.slice(args.offset, args.offset + 8192) };
    })).body.result;
  };
  const reply = await upload(png);
  const path = reply.structuredContent.details.image;
  const paths = [path];
  try {
    expect(reply.structuredContent.assets).toEqual([mask]);
    expect(await readFile(path)).toEqual(Buffer.from(png, "base64"));
    expect((await upload(png)).structuredContent.details.image).toBe(path);
    const otherId = "local-12345678-1234-4234-8234-123456789abd";
    expect((await upload(png, otherId, id)).isError).toBe(true);
    const otherPath = (await upload(png, otherId)).structuredContent.details.image;
    paths.push(otherPath);
    expect(otherPath).not.toBe(path);
    const changed = Buffer.from(png, "base64");
    changed[changed.length - 1] ^= 1;
    await writeFile(path, changed);
    const restored = (await upload(png)).structuredContent.details.image;
    paths.push(restored);
    expect(restored).not.toBe(path);
    expect(await readFile(restored)).toEqual(Buffer.from(png, "base64"));
    expect(await readFile(path)).toEqual(changed);
    const changedPath = (await upload(changed.toString("base64"))).structuredContent.details.image;
    paths.push(changedPath);
    expect(changedPath).not.toBe(restored);
    expect(await readFile(changedPath)).toEqual(changed);
    expect((await upload("aW52YWxpZA==")).structuredContent).toEqual(job);
    for (let i = 0; i < 8; i++) {
      const jobId = `local-12345678-1234-4234-8234-123456789ab${i}`;
      paths.push((await upload(png, jobId)).structuredContent.details.image);
    }
    await expect(stat(changedPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(paths.at(-1)!)).toEqual(Buffer.from(png, "base64"));
  } finally {
    await clearPreviews();
    for (const saved of paths) await rm(dirname(saved), { recursive: true, force: true });
  }
});

test("report uses a fixed repository and stdin, rejecting log inclusion and bounding CLI failures", async () => {
  let calls = 0;
  let issue = "";
  const fake = ((file, args, options, callback) => {
    calls++;
    expect(file).toBe("gh");
    expect(args).toEqual(["issue", "create", "--repo", "ngominhtrungcmag/editor", "--title", "Fixture", "--body-file", "-"]);
    expect(options).toMatchObject({ maxBuffer: 4096, timeout: 20_000, env: { GH_PROMPT_DISABLED: "1" } });
    const stdin = new PassThrough();
    stdin.on("data", (bytes) => { issue += bytes; });
    stdin.on("end", () => callback(null, "https://github.com/ngominhtrungcmag/editor/issues/1\n", ""));
    return { stdin };
  }) as NonNullable<Parameters<typeof reportIssue>[3]>;
  const mockReport: typeof reportIssue = (args, version, signal) => reportIssue(args, version, signal, fake);
  const report = await call("report", { title: "Fixture", body: "Reproduction", commands: ["dapi check"] }, unavailable, mockReport);
  expect(report.body.result.structuredContent).toEqual({ url: "https://github.com/ngominhtrungcmag/editor/issues/1" });
  expect(issue).toContain("Reproduction\n\n## Repro\n\ndapi check");
  expect(issue).toContain("| app | fixture |");
  expect(issue).not.toContain("App logs");
  for (const input of [{ title: "Fixture", logs: 1 }, { title: "Fixture\nextra" }, { title: "Fixture", body: "a".repeat(17000) }]) {
    const denied = await call("report", input, unavailable, mockReport);
    expect(denied.body.result.isError).toBe(true);
  }
  expect(calls).toBe(1);
  const fail = ((_file, _args, _options, cb) => {
    queueMicrotask(() => cb(new Error("private stderr"), "", "private stderr"));
    return {};
  }) as NonNullable<Parameters<typeof reportIssue>[3]>;
  await expect(reportIssue({ title: "Fixture" }, "fixture", new AbortController().signal, fail)).rejects.toThrow("could not confirm");
});
