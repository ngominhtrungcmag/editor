/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ByokSocketServer } from "./byok-socket";
import { byokSocketPaths, validateByokSocket } from "@diffusionstudio/dapi/byok-socket";

let root: string;
const servers: ByokSocketServer[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(process.platform === "darwin" ? "/private/tmp" : "/tmp", "dapi-byok-"));
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  await rm(root, { recursive: true });
});

function listener(): ByokSocketServer {
  const server = new ByokSocketServer({ root, requestHandler: (req, res) => res.end(req.url) });
  servers.push(server);
  return server;
}

function get(socketPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: "/mcp", agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("error", reject);
      res.on("end", () => resolve(body));
    });
    req.on("error", reject).end();
  });
}

function leaveStaleSocket(socket: string): void {
  execFileSync(process.execPath, ["-e", `
    const path = process.argv[1];
    require("node:net").createServer().listen(path, () => {
      require("node:fs").chmodSync(path, 0o600);
      process.exit(0);
    });
  `, socket]);
}

describe("private BYOK Unix socket", () => {
  it("serves HTTP, creates private paths and removes the socket on stop", async () => {
    const server = listener();
    const { directory, socket } = byokSocketPaths(root);
    await server.start();
    expect(server.socketPath).toBe(socket);
    expect((await lstat(directory)).mode & 0o7777).toBe(0o700);
    expect(validateByokSocket(socket).mode & 0o7777).toBe(0o600);
    expect(await get(socket)).toBe("/mcp");
    await server.stop();
    await expect(lstat(socket)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows exactly one of two simultaneous starts and leaves its socket intact", async () => {
    const first = listener();
    const second = listener();
    const results = await Promise.allSettled([first.start(), second.start()]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const [winner, loser] = results[0].status === "fulfilled" ? [first, second] : [second, first];
    await expect(loser.start()).rejects.toThrow("already in use");
    await loser.stop();
    expect(await get(winner.socketPath)).toBe("/mcp");
    await winner.stop();
    await loser.start();
    await winner.stop();
    expect(await get(loser.socketPath)).toBe("/mcp");
  });

  it("recovers a secure stale socket", async () => {
    const { directory, socket } = byokSocketPaths(root);
    await mkdir(directory, { mode: 0o700 });
    leaveStaleSocket(socket);
    expect(validateByokSocket(socket).isSocket()).toBe(true);
    await listener().start();
    expect(await get(socket)).toBe("/mcp");
  });

  it("rejects a stale socket with overly permissive mode without removing it", async () => {
    const { directory, socket } = byokSocketPaths(root);
    await mkdir(directory, { mode: 0o700 });
    leaveStaleSocket(socket);
    await chmod(socket, 0o666);
    await expect(listener().start()).rejects.toThrow("not a private socket");
    expect((await lstat(socket)).isSocket()).toBe(true);
  });

  it("rejects a directory with overly permissive mode without changing it", async () => {
    const { directory } = byokSocketPaths(root);
    await mkdir(directory, { mode: 0o755 });
    await chmod(directory, 0o755);
    await expect(listener().start()).rejects.toThrow("not a private directory");
    expect((await lstat(directory)).mode & 0o7777).toBe(0o755);
  });

  it("rejects a symlink in place of the directory", async () => {
    const { directory } = byokSocketPaths(root);
    const target = join(root, "target");
    await mkdir(target, { mode: 0o700 });
    await symlink(target, directory);
    await expect(listener().start()).rejects.toThrow("not a private directory");
    expect(() => byokSocketPaths(directory)).toThrow("not a private directory");
  });

  it("rejects a different owner", () => {
    const uid = process.getuid!();
    const getuid = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    try {
      expect(() => byokSocketPaths(root)).toThrow("not a private directory");
    } finally {
      getuid.mockRestore();
    }
  });

  it("does not create the socket directory through a replaced root", async () => {
    const target = join(root, "target");
    const testRoot = join(root, "test-root");
    await mkdir(testRoot, { mode: 0o700 });
    const server = new ByokSocketServer({ root: testRoot, requestHandler: (_req, res) => res.end() });
    await rename(testRoot, target);
    await symlink(target, testRoot);
    await expect(server.start()).rejects.toThrow("not a private directory");
    await expect(lstat(join(target, "diffusionstudio"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["file", "symlink"])("rejects a %s in place of the socket", async (type) => {
    const { directory, socket } = byokSocketPaths(root);
    await mkdir(directory, { mode: 0o700 });
    if (type === "file") await writeFile(socket, "unrelated", { mode: 0o600 });
    else await symlink(join(root, "missing"), socket);
    await expect(listener().start()).rejects.toThrow("not a private socket");
    expect((await lstat(socket))[type === "file" ? "isFile" : "isSymbolicLink"]()).toBe(true);
  });

  it("checks the encoded length before touching the filesystem", () => {
    expect(() => byokSocketPaths(join(root, "é".repeat(51)))).toThrow("too long");
  });
});
