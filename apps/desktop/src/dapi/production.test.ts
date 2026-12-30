/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DapiServer } from "./server";

import type { DapiServerDeps } from "./server";
import type { ProductionApi } from "../production/api";

vi.mock("electron", () => ({ ipcMain: { on: vi.fn() }, app: { getPath: () => "/nowhere" }, shell: {}, BrowserWindow: class {}, clipboard: {}, dialog: {} }));
vi.mock("../credentials", () => ({ credentialVault: () => ({ storageAvailable: () => true }) }));

const intent = {
  objective: "o", audience: "a", narrative: "n", direction: {}, palette: [], typography: [],
  mandatory: [{ id: "m1", gate: "G3", text: "the logo is centred", severity: "major" }],
  preferences: [], prohibitions: [], references: [], delivery: { width: 1920, height: 1080, fps: 30, audio: false },
};
const shotContract = {
  id: "s1", scene: "main", start: 0, end: 30, purpose: "p",
  subjects: [{ id: "logo", description: "d", node: "logo" }],
  requirements: intent.mandatory,
  checks: [{ kind: "visible", subject: "logo", from: 0, to: 30, id: "c1", severity: "major" }],
  keyframes: [0], continuity: [], allowedDeviations: [], forbidden: [], references: [],
};

function stubApi() {
  const method = () => vi.fn(async () => ({ ok: true }) as never);
  return {
    view: method(), run: method(), shot: method(), approvePlan: method(), approveShot: method(),
    approveFinal: method(), grantRetries: method(), restoreCheckpoint: method(),
    readEvidence: vi.fn(async () => new Uint8Array([1])),
  } satisfies ProductionApi;
}

let temp: string;
let project: string;
let api: ReturnType<typeof stubApi>;
let open: { dir: string; window: object }[];
let last: string | null;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "dapi-production-test-"));
  project = join(temp, "film");
  await mkdir(project);
  await writeFile(join(project, "index.tsx"), "export default () => null;");
  api = stubApi();
  open = [{ dir: project, window: {} }];
  last = null;
});

afterEach(() => rm(temp, { recursive: true, force: true }));

function createServer(overrides?: Partial<DapiServerDeps>): DapiServer {
  return new DapiServer({
    version: "0",
    logs: () => [],
    docsDir: null,
    notes: null as never,
    production: api,
    window: {
      hold: () => () => {},
      activity: () => () => {},
      canReopen: () => false,
      openProjects: () => open,
      windowOf: (path: string) => open.find((entry) => entry.dir === path)?.window ?? null,
      projectAround: () => null,
      lastProject: () => last,
    } as never,
    byok: null as never,
    ...overrides,
  });
}

async function connect(query = new URLSearchParams(), server = createServer()): Promise<Client> {
  const session = (server as unknown as { createSession(t: string, q: URLSearchParams): { connect(t: unknown): Promise<void> } }).createSession("tcp", query);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await session.connect(serverSide);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(clientSide);
  return client;
}

const text = (result: unknown) => JSON.stringify((result as { content: unknown }).content);

describe("production and shot tools", () => {
  it("applies the switch to existing sessions and the instructions of new sessions", async () => {
    await writeFile(join(temp, "INSTRUCTIONS.md"), "Read these skills:\n- `skills/film-production.md` for films.\n- `skills/editor.md` for edits.\n");
    let enabled = true;
    const server = createServer({ docsDir: temp, productionEnabled: () => enabled });
    const client = await connect(undefined, server);
    const calls = [
      { name: "production", arguments: { operation: "status" } },
      { name: "shot", arguments: { operation: "list" } },
    ];
    const listed = async (session: Client) => (await session.listTools()).tools.map(({ name }) => name);
    expect(client.getInstructions()).toContain("skills/film-production.md");
    expect(await listed(client)).toEqual(expect.arrayContaining(["production", "shot"]));

    enabled = false;
    for (const call of calls) {
      const result = await client.callTool(call);
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("The film harness is off. Turn it on in Settings > Film harness.");
    }
    expect(api.run).not.toHaveBeenCalled();
    expect(api.shot).not.toHaveBeenCalled();
    const hidden = await listed(client);
    expect(hidden).not.toContain("production");
    expect(hidden).not.toContain("shot");
    expect(hidden).toContain("context");
    const offSession = await connect(undefined, server);
    expect(offSession.getInstructions()).not.toContain("skills/film-production.md");
    expect(offSession.getInstructions()).toContain("skills/editor.md");
    expect(await listed(offSession)).toEqual(hidden);

    enabled = true;
    for (const call of calls) expect((await offSession.callTool(call)).isError).toBeFalsy();
    expect(await listed(client)).toEqual(expect.arrayContaining(["production", "shot"]));
    const onSession = await connect(undefined, server);
    expect(onSession.getInstructions()).toContain("skills/film-production.md");
    await Promise.all([client.close(), offSession.close(), onSession.close()]);
  });

  it("routes every operation to the engine, in the session's project", async () => {
    const client = await connect();
    for (const args of [
      { operation: "create", intent }, { operation: "plan", shots: [shotContract] }, { operation: "status" },
      { operation: "finalize", path: join(temp, "out.mp4") }, { operation: "resume" }, { operation: "cancel" },
    ]) {
      const result = await client.callTool({ name: "production", arguments: args });
      expect(result.isError, text(result)).toBeFalsy();
      expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ operation: args.operation, dir: project }), expect.any(AbortSignal));
    }
    for (const operation of ["list", "get", "render", "review", "brief"]) {
      const result = await client.callTool({ name: "shot", arguments: { operation, shotId: "s1" } });
      expect(result.isError, text(result)).toBeFalsy();
      expect(api.shot).toHaveBeenLastCalledWith(expect.objectContaining({ operation, dir: project }), expect.any(AbortSignal));
    }
    expect(api.approvePlan).not.toHaveBeenCalled();
  });

  it("publishes shot checks as one closed object each, not two halves nothing satisfies", async () => {
    const client = await connect();
    const tool = (await client.listTools()).tools.find(({ name }) => name === "production")!;
    const schema = JSON.stringify(tool.inputSchema);
    expect(schema).not.toContain('"allOf"');
    expect(schema).toContain('"facing"');
  });

  it.each([
    [{ operation: "create" }, "create requires intent"],
    [{ operation: "plan" }, "plan requires shots"],
    [{ operation: "finalize" }, "finalize requires path"],
    [{ operation: "finalize", path: "out.mp4" }, "path must be absolute"],
    [{ operation: "approve" }, "operation"],
    [{ operation: "status", status: "PASS" }, "status"],
    [{ operation: "status", gates: [] }, "gates"],
    [{ operation: "status", approved: true }, "approved"],
    [{ operation: "finalize", path: "/a.mp4", evidence: ["x"] }, "evidence"],
    [{ operation: "create", intent: { ...intent, approved: true } }, "approved"],
    [{ operation: "create", intent: { ...intent, mandatory: [{ ...intent.mandatory[0], status: "PASS" }] } }, "status"],
    [{ operation: "plan", shots: [{ ...shotContract, approved: true }] }, "approved"],
    [{ operation: "plan", shots: [{ ...shotContract, checks: [{ ...shotContract.checks[0], status: "PASS" }] }] }, "status"],
  ])("refuses %j", async (args, message) => {
    const client = await connect();
    const result = await client.callTool({ name: "production", arguments: args });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(message);
    expect(api.run).not.toHaveBeenCalled();
  });

  it.each(["get", "render", "review", "brief"])("needs a shotId to %s, and takes no verdict", async (operation) => {
    const client = await connect();
    expect(text(await client.callTool({ name: "shot", arguments: { operation } }))).toContain(`${operation} requires shotId`);
    expect((await client.callTool({ name: "shot", arguments: { operation, shotId: "s1", approved: true } })).isError).toBe(true);
    expect(api.shot).not.toHaveBeenCalled();
  });

  it("finds the project as renderer tools do", async () => {
    const other = join(temp, "other");
    await mkdir(other);
    await writeFile(join(other, "index.tsx"), "export default () => null;");
    const status = async (client: Client, args = {}) => client.callTool({ name: "production", arguments: { operation: "status", ...args } });

    open.push({ dir: other, window: {} });
    expect(text(await status(await connect()))).toContain("Several projects are open");
    await status(await connect(new URLSearchParams({ project: other })));
    expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ dir: other }), expect.any(AbortSignal));
    expect(text(await status(await connect(new URLSearchParams({ project: temp }))))).toContain("not open in the editor");

    open = [];
    expect(text(await status(await connect()))).toContain("No project open");
    last = other;
    await status(await connect());
    expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ dir: other }), expect.any(AbortSignal));
    // Named outright, it need not be open.
    await status(await connect(), { dir: project });
    expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ dir: project }), expect.any(AbortSignal));
  });

  it("refuses a dir that is not a project folder", async () => {
    const client = await connect();
    for (const dir of [temp, join(temp, "missing"), "film", join(project, "index.tsx")]) {
      const result = await client.callTool({ name: "production", arguments: { operation: "status", dir } });
      expect(text(result), dir).toContain("not a project folder");
    }
    expect(api.run).not.toHaveBeenCalled();
  });

  it("returns a render's pictures inline, and only their paths in the text", async () => {
    api.shot.mockResolvedValue({ state: "VISUAL_REVIEW", images: [{ timecode: "0f", png: new Uint8Array([137, 80, 78, 71]) }] } as never);
    const client = await connect();
    const result = await client.callTool({ name: "shot", arguments: { operation: "render", shotId: "s1" } });
    const [first, second] = result.content as { type: string }[];
    expect(second).toMatchObject({ type: "image", mimeType: "image/png" });
    const output = result.structuredContent as { state: string; images: { path: string }[] };
    expect(output).toMatchObject({ state: "VISUAL_REVIEW", images: [{ timecode: "0f" }] });
    expect(JSON.parse((first as unknown as { text: string }).text)).toEqual(output);
    await rm(dirname(output.images[0]!.path), { recursive: true });
  });
});
