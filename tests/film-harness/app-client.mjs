// SPDX-License-Identifier: MPL-2.0

// FILM_BENCH_CLIENT adapter. Build the web entry as described in render-probe.mjs.
// FILM_REVIEWER=scripted opts into canned visual verdicts; default: real reviewer.
// FILM_REVIEWER_SETTINGS can name a reviewer.json for the isolated real reviewer.
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHarnessClient } from "./client.mjs";
import { launchRenderProbe } from "./render-probe.mjs";

const MCP_TIMEOUT = 15 * 60_000;

function patchExactly(main, pattern, substitute, label) {
  const matches = [...main.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`Isolated app patch for ${label} expected one match, found ${matches.length}; check the bundled main wiring`);
  return main.replace(pattern, substitute);
}

// Serialized into the copied main bundle. The command is single-use and the
// test fails if the actual dialog title does not match the action it requested.
function answerNativeDialog(commandFile, journalFile) {
  const fs = require("node:fs");
  return async (...args) => {
    const options = args.at(-1);
    const text = { title: options.title, message: options.message, detail: options.detail, buttons: options.buttons };
    let command;
    try {
      command = JSON.parse(fs.readFileSync(commandFile, "utf8"));
      fs.unlinkSync(commandFile);
      if (![text.title, text.message].includes(command.title)) throw new Error(`Unexpected native dialog: ${JSON.stringify(text)}`);
      const index = text.buttons?.findIndex((label, i) => i !== options.cancelId && label !== "Cancel");
      if (index === undefined || index < 0 || text.buttons.length !== 2) throw new Error(`Cannot identify the confirmation button: ${JSON.stringify(text)}`);
      const response = command.confirm ? index : 1 - index;
      fs.appendFileSync(journalFile, `${JSON.stringify({ ...text, response })}\n`);
      return { response, checkboxChecked: false };
    } catch (error) {
      fs.appendFileSync(journalFile, `${JSON.stringify({ ...text, error: error.message })}\n`);
      throw error;
    }
  };
}

function scriptedReviewer() {
  return {
    async review(request, signal) {
      signal.throwIfAborted();
      return {
        status: "reviewed", reviewer: { id: "film-slice-scripted", model: "canned visual pass", version: "1" }, usage: { inputTokens: 0, outputTokens: 0 },
        answer: {
          verdicts: request.requirements.map(({ id }) => ({
            requirementId: id, verdict: "pass", observation: "Scripted visual verdict for workflow testing; no visual assessment was made.",
            frame: request.images.find(({ kind }) => kind === "render")?.frame ?? null, region: null, repair: null, confidence: 1,
          })),
          otherDefects: [],
        },
      };
    },
  };
}

export function patchProductionMain(main, { commandFile, journalFile, reviewer }) {
  main = patchExactly(main, /\b\w+\.dialog\.showMessageBox(?=\(\{ type: "question", message(?:: \w+)?, detail, buttons: \["Confirm", "Cancel"\])/g,
    `(${answerNativeDialog.toString()})(${JSON.stringify(commandFile)}, ${JSON.stringify(journalFile)})`, "the production native dialog");
  return reviewer === "scripted" ? patchExactly(main, /(?<=\breviewer: )createReviewer\d*\(\w+\.app\.getPath\("userData"\)\)/g,
    `(${scriptedReviewer.toString()})()`, "the production reviewer") : main;
}

export async function connectMcp(url) {
  const client = new Client({ name: "orbital-film-harness-test", version: "1" });
  try { await client.connect(new StreamableHTTPClientTransport(new URL(url))); }
  catch (error) { await client.close(); throw error; }
  return client;
}

export async function createAppClient({
  reviewer = process.env.FILM_REVIEWER ?? "real", settings = process.env.FILM_REVIEWER_SETTINGS,
  mcpPort = 3421, debugPort = 9501, onCall = () => {}, reviewerHome = process.env.FILM_BENCH_CLI_HOME,
} = {}) {
  assert(["scripted", "real"].includes(reviewer), `Unknown reviewer: ${reviewer}`);
  let commandFile, journalFile, mcp;
  const probe = await launchRenderProbe({ mcpPort, debugPort, async patchMain(main, { dir, profile, dist }) {
    commandFile = join(dir, "dialog-command.json");
    journalFile = join(dir, "dialog-journal.jsonl");
    if (settings && reviewer === "real") {
      const production = join(profile, "production");
      await mkdir(production, { recursive: true });
      await copyFile(settings, join(production, "reviewer.json"));
    }
    if (reviewer === "real" && reviewerHome) {
      // Leave Electron on its temporary HOME; only the isolated review providers see CLI auth.
      const agentHost = join(dist, "agent-host.mjs");
      const source = await readFile(agentHost, "utf8");
      await mkdir(join(profile, "review-config"), { recursive: true });
      const authPath = join(reviewerHome, ".codex");
      // Codex app-server has no --ignore-user-config; give it only the existing auth entry.
      const codexHome = join(profile, "review-config");
      await symlink(join(authPath, "auth.json"), join(codexHome, "auth.json"), "file");
      await writeFile(agentHost, `process.env.CODEX_HOME = ${JSON.stringify(codexHome)};\n${source}`);
    }
    return patchProductionMain(main, { commandFile, journalFile, reviewer });
  } });
  const url = `http://127.0.0.1:${mcpPort}/mcp`;
  const projects = new Map();
  let capturedDialogs = 0;

  async function logged(tool, args, run) {
    const at = new Date().toISOString();
    try {
      const result = await run();
      await onCall({ at, tool, args, result });
      return result;
    } catch (error) {
      await onCall({ at, tool, args, error: { message: error.message, code: error.code } });
      throw error;
    }
  }

  async function call(tool, args) {
    return logged(tool, args, async () => {
      const reply = await mcp.callTool({ name: tool, arguments: args }, undefined, { timeout: MCP_TIMEOUT });
      if (reply.isError || !reply.structuredContent) throw new Error(reply.content?.[0]?.text || `Missing structured result for ${tool}`);
      return reply.structuredContent;
    });
  }

  async function visual(tool, args, dir) {
    assert(["check", "capture"].includes(tool), "Only benchmark visual tools are allowed");
    await open(dir);
    const scoped = await connectMcp(`${url}?project=${encodeURIComponent(dir)}`);
    try {
      return await logged(tool, { ...args, dir }, async () => {
        const reply = await scoped.callTool({ name: tool, arguments: args }, undefined, { timeout: MCP_TIMEOUT });
        if (reply.isError || !reply.structuredContent) throw new Error(reply.content?.[0]?.text || `Missing structured result for ${tool}`);
        return reply.structuredContent;
      });
    } finally { await scoped.close(); }
  }

  async function open(dir) {
    if (!projects.has(dir)) {
      const project = await call("open", { dir });
      assert(project.id, "The app did not return an open project id");
      projects.set(dir, project);
    }
    return projects.get(dir);
  }

  async function desktop(channel, args) {
    const project = await open(args.dir);
    const route = `#/projects/${encodeURIComponent(project.id)}`;
    return logged(channel, args, async () => {
      const reply = await probe.evaluatePage((url) => url.hash === route, `new Promise((done) => {
        const id = crypto.randomUUID();
        const timeout = setTimeout(() => { off(); done({ error: "Desktop IPC timed out" }); }, 30000);
        const off = window.desktop.on("main:response", (reply) => {
          if (reply.id !== id) return;
          clearTimeout(timeout);
          off();
          if (reply.ok && reply.data?.bytes instanceof Uint8Array) reply.data = { bytes: Array.from(reply.data.bytes) };
          done(reply);
        });
        window.desktop.send("main:request", { id, channel: ${JSON.stringify(channel)}, data: ${JSON.stringify(args)} });
      })`);
      if (!reply.ok) throw Object.assign(new Error(reply.error), { code: reply.code });
      return reply.data;
    });
  }

  async function readDialogs() {
    const contents = await readFile(journalFile, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    const entries = contents.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    for (const entry of entries.slice(capturedDialogs)) await onCall({ at: new Date().toISOString(), tool: "dialog.showMessageBox", result: entry });
    capturedDialogs = entries.length;
    return entries;
  }

  const view = (args) => desktop("production:view", args);
  async function decide(channel, title, args, confirm = true) {
    const before = capturedDialogs;
    await writeFile(commandFile, JSON.stringify({ title, confirm }), { flag: "wx" });
    try {
      const result = await desktop(channel, args);
      const entries = await readDialogs();
      assert.equal(entries.length, before + 1, `Expected one native dialog for ${channel}`);
      assert(!entries.at(-1).error, entries.at(-1).error);
      return result;
    } finally {
      await rm(commandFile, { force: true });
      await readDialogs();
    }
  }

  async function approvePlan({ dir }) {
    const current = await view({ dir });
    assert(current?.stateHash, "The production view did not provide a plan state hash");
    const result = await decide("production:approve-plan", "Approve production plan?", { dir, stateHash: current.stateHash });
    assert.equal(result.state, "SHOTS", "The plan did not enter the SHOTS state after the native confirmation");
    return { ...result, approved: true, humanInterventions: 1 };
  }

  async function connect() {
    const deadline = Date.now() + 10_000;
    while (true) {
      try { mcp = await connectMcp(url); return; }
      catch (error) { if (Date.now() >= deadline) throw error; await delay(150); }
    }
  }
  try {
    await connect();
    const api = createHarnessClient({ mcp: { callTool: async ({ name, arguments: args }) => {
      if (name === "production" && args.operation === "create" && args.dir) await open(args.dir);
      return { structuredContent: await call(name, args) };
    } }, approvePlan });
    console.error(`Film harness reviewer: ${reviewer === "real" ? "real (app configuration)" : "scripted (canned visual verdicts)"}`);
    return { ...api, call, visual, view, open, decide, readDialogs, reviewer, dir: probe.dir, profile: probe.profile,
      async restart() {
        await mcp.close();
        projects.clear();
        await probe.restart();
        await connect();
      },
      readEvidence: async (args) => Uint8Array.from((await desktop("production:read-evidence", args)).bytes),
      async close() { try { await mcp.close(); } finally { await probe.close(); } },
    };
  } catch (error) {
    try { await mcp?.close(); } finally { await probe.close(); }
    throw error;
  }
}
