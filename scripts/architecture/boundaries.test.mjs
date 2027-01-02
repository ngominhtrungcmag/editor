/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Lightweight behavior regressions for existing host contracts. This loads
// only reviewed repository modules with explicit fake Electron/provider edges;
// it does not evaluate imported project source, launch Electron, or make calls
// to a real model provider. Full workspace/native acceptance remains separate.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const root = new URL("../../", import.meta.url);
const requireBuiltin = createRequire(import.meta.url);
const permittedBuiltins = new Set(["node:path", "node:fs/promises"]);
function load(file, imports = {}) {
  const text = readFileSync(new URL(file, root), "utf8");
  const { outputText } = ts.transpileModule(text, {
    fileName: file, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, verbatimModuleSyntax: false,
    },
  });
  const module = { exports: {} };
  const require = (id) => {
    if (Object.hasOwn(imports, id)) return imports[id];
    if (permittedBuiltins.has(id)) return requireBuiltin(id);
    throw new Error(`Unexpected test dependency "${id}" in ${file}; this harness may not execute it.`);
  };
  const logs = [];
  // Only the checked-in, explicitly named modules above. The user fixture below
  // is parsed as data by the descriptor module, never passed to this loader.
  const run = new Function("module", "exports", "require", "console", outputText);
  run(module, module.exports, require, {
    log: (...parts) => logs.push(parts), warn: (...parts) => logs.push(parts), error: (...parts) => logs.push(parts),
  });
  return { exports: module.exports, logs };
}
const main = load("packages/desktop-host/src/main-channels.ts").exports;
const dapi = load("packages/dapi/src/ipc.ts").exports;
const catalog = load("packages/ai-providers/src/catalog.ts").exports;
const atomic = load("packages/desktop-host/src/atomic.ts").exports;
const vaultModule = load("apps/desktop/src/credentials/vault.ts", { "@orbital/ai-providers/catalog": catalog, "../atomic": atomic });
const credentialModule = load("apps/desktop/src/credentials/ipc.ts", { "../main-channels": main, "./vault": vaultModule.exports });
const { MAIN_CHANNELS: channels, MAIN_WIRE } = main;
const { DAPI_WIRE } = dapi;
const appUrl = "file:///fixture/index.html";

function bridgeFixture() {
  const frame = { url: `${appUrl}#/project` }, contents = { mainFrame: frame };
  const event = { sender: contents, senderFrame: frame };
  const handlers = new Map();
  return {
    frame, contents, event,
    bridge: { handle: (channel, handler) => handlers.set(channel, handler) },
    getContents: (from) => from.sender === contents ? contents : undefined,
    async call(channel, data, from = event) {
      assert.ok(handlers.has(channel), `Missing registered handler: ${channel}`);
      return handlers.get(channel)(data, from);
    },
  };
}
const foreignFrame = { url: `${appUrl}#foreign` };

test("actual preload whitelists incoming/outgoing wires, exposes no Electron event or arbitrary API", () => {
  const sent = [], listeners = new Map();
  let exposure;
  const electron = {
    contextBridge: { exposeInMainWorld: (name, object) => { exposure = { name, object }; } },
    ipcRenderer: {
      send: (...args) => sent.push(args),
      on: (channel, listener) => listeners.set(channel, listener),
      removeListener: (channel, listener) => { if (listeners.get(channel) === listener) listeners.delete(channel); },
    },
    webUtils: { getPathForFile: () => "/fixture/video.mp4" },
  };
  load("apps/desktop/src/preload.ts", { electron, "./main-channels": main, "@orbital/dapi": dapi });
  assert.equal(exposure.name, "desktop");
  assert.deepEqual(Object.keys(exposure.object).sort(), ["getPathForFile", "on", "platform", "send"]);
  const desktop = exposure.object;
  const rejected = ["invented", MAIN_WIRE.EVENT, DAPI_WIRE.CALL];
  for (const channel of rejected) {
    desktop.send(channel, { payload: "ignored" });
    desktop.on(MAIN_WIRE.REQUEST, () => assert.fail("wrong direction"));
  }
  assert.equal(sent.length, 0);
  assert.equal(listeners.size, 0);
  desktop.send(MAIN_WIRE.REQUEST, { id: "fixture" });
  desktop.send(DAPI_WIRE.REPLY, { id: "fixture", ok: true });
  assert.equal(sent.length, 2);
  const messages = [];
  const stop = desktop.on(MAIN_WIRE.RESPONSE, (...args) => messages.push(args));
  listeners.get(MAIN_WIRE.RESPONSE)({ secretEvent: true }, { ok: true });
  assert.deepEqual(messages, [[{ ok: true }]]);
  stop();
  assert.equal(listeners.size, 0);
});

test("credential replies contain only masked summaries; local agent provider consent is off and revocable per provider", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbital-guard-vault-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fakeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    // Fixture codec only, never production encryption or a real credential.
    encryptString: (value) => Buffer.from(value.split("").reverse().join("")),
    decryptString: (bytes) => bytes.toString().split("").reverse().join(""),
  };
  const vault = new vaultModule.exports.CredentialVault(join(dir, "vault.json"), fakeStorage, "linux");
  const fixture = bridgeFixture();
  credentialModule.exports.registerCredentialIpc(fixture.bridge, vault, fixture.getContents, appUrl);
  const key = "fixture-not-a-real-key";
  await assert.rejects(fixture.call(channels.CREDENTIALS_SAVE, { provider: "google", key }, { sender: fixture.contents, senderFrame: foreignFrame }), /Untrusted/);
  assert.equal(await vault.getCredential("google", "desktop"), null);
  const saved = await fixture.call(channels.CREDENTIALS_SAVE, { provider: "google", key });
  const status = await fixture.call(channels.CREDENTIALS_STATUS, undefined);
  assert.equal(saved.masked, "••••••••");
  assert.ok(!JSON.stringify([saved, status, ...credentialModule.logs, ...vaultModule.logs]).includes(key));
  assert.equal(await vault.getCredential("google", "desktop"), key);
  assert.equal(await vault.getCredential("google", "local-agent"), null);
  await assert.rejects(fixture.call(channels.CREDENTIALS_AGENT_ACCESS, { provider: "google", allowed: true }, { sender: {}, senderFrame: fixture.frame }), /Untrusted/);
  await assert.rejects(fixture.call(channels.CREDENTIALS_AGENT_ACCESS, { provider: "google", allowed: "true" }), /Invalid/);
  assert.equal(await vault.getCredential("google", "local-agent"), null);
  await fixture.call(channels.CREDENTIALS_AGENT_ACCESS, { provider: "google", allowed: true });
  assert.equal(await vault.getCredential("google", "local-agent"), key);
  assert.equal(await vault.getCredential("fal", "local-agent"), null);
  await fixture.call(channels.CREDENTIALS_AGENT_ACCESS, { provider: "google", allowed: false });
  assert.equal(await vault.getCredential("google", "local-agent"), null);
  assert.ok(!(await readFile(join(dir, "vault.json"), "utf8")).includes(key));
});

test("trusted top-frame and well-shaped BYOK calls only; no provider submission for foreign, malformed or untrusted input", async () => {
  const fixture = bridgeFixture(), calls = [];
  const gateway = {
    submit: async (args) => { calls.push(args); return { status: "fixture" }; },
    validateCredential: async (provider) => { calls.push(provider); return "valid"; },
  };
  const byok = load("apps/desktop/src/ai-providers/ipc.ts", {
    "@orbital/dapi": { BYOK_JOB_PREFIX: "byok:", isByokProvider: catalog.isProviderId },
    "@orbital/dapi/byok-socket": { supportsByokSocket: () => false },
    "../main-channels": main, "../credentials/ipc": credentialModule.exports,
    "./deliver": { deliver: (_gateway, value) => value },
  }).exports;
  byok.registerByokIpc(fixture.bridge, gateway, fixture.getContents, appUrl);
  const payload = { provider: "google", input: { model: "fixture" }, target: { kind: "disk", path: null } };
  await assert.rejects(fixture.call(channels.BYOK_GENERATE, payload, { sender: fixture.contents, senderFrame: foreignFrame }), /Untrusted/);
  await assert.rejects(fixture.call(channels.BYOK_GENERATE, { ...payload, extra: true }), /Invalid/);
  await assert.rejects(fixture.call(channels.BYOK_GENERATE, { ...payload, provider: "unreviewed" }), /Invalid/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await fixture.call(channels.BYOK_GENERATE, payload), { status: "fixture" });
  assert.equal(calls[0].source, "desktop");
  assert.equal(calls.length, 1);
});

test("actual film approval IPC rejects other windows/folders and forwards current identity + state hash for engine verification", async () => {
  const fixture = bridgeFixture(), calls = [];
  const production = { approveShot: (...args) => { calls.push(args); return { ok: "fixture" }; } };
  const ipc = load("apps/desktop/src/production/ipc.ts", { "../main-channels": main, "../credentials/ipc": credentialModule.exports }).exports;
  ipc.registerProductionIpc(fixture.bridge, production, fixture.getContents, appUrl,
    (_event, dir) => dir === "/fixture/film" ? dir : null);
  const payload = { dir: "/fixture/film", productionId: "production-1", shotId: "shot-1", stateHash: "current-hash", approve: true };
  await assert.rejects(fixture.call(channels.PRODUCTION_APPROVE_SHOT, payload, { sender: fixture.contents, senderFrame: foreignFrame }), /Untrusted/);
  await assert.rejects(fixture.call(channels.PRODUCTION_APPROVE_SHOT, { ...payload, dir: "/fixture/another-film" }), /not open/);
  await assert.rejects(fixture.call(channels.PRODUCTION_APPROVE_SHOT, { ...payload, stateHash: "" }), /Invalid/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await fixture.call(channels.PRODUCTION_APPROVE_SHOT, payload), { ok: "fixture" });
  assert.deepEqual(calls, [["/fixture/film", "shot-1", "current-hash", true, "production-1"]]);
});

test("explicit reviewer setting propagates model selection; an incomplete setting never invokes the mock reviewer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbital-guard-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "production"));
  const settings = join(dir, "production", "reviewer.json"), calls = [];
  const reviewer = load("apps/desktop/src/production/reviewer.ts", {
    "../agent-chat": { agentChatReview: async (...args) => {
      calls.push(args); return { status: "failed", reason: "no-vision", message: "fixture unavailable" };
    } },
  }).exports.createReviewer(dir);
  await writeFile(settings, JSON.stringify({ harness: "claude" }));
  const request = { fixture: true };
  const signal = new AbortController().signal;
  assert.equal((await reviewer.review(request, signal)).reason, "unavailable");
  assert.equal(calls.length, 0);
  await writeFile(settings, JSON.stringify({ harness: "claude", model: "fixture", effort: "high" }));
  assert.equal((await reviewer.review(request, signal)).reason, "no-vision");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [request, { harness: "claude", model: "fixture", effort: "high" }, signal]);
});

test("harmless imported descriptor discovery and entry validation never execute package scripts or project source", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "orbital-guard-project-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const descriptor = join(dir, "fixture.orbital");
  const packagePath = join(dir, "package.json");
  const document = JSON.stringify({ version: 2, id: "fixture", name: "Fixture", entry: "index.tsx", assets: "assets.yml", settings: {} });
  const packageText = JSON.stringify({ name: "fixture", scripts: { install: "node marker-fixture.js" } });
  await writeFile(descriptor, document);
  // If mistakenly executed, these source files would immediately fail the test.
  await writeFile(join(dir, "index.tsx"), 'throw new Error("fixture source must not execute during descriptor inspection");');
  await writeFile(join(dir, "marker-fixture.js"), 'throw new Error("fixture install must not execute during descriptor inspection");');
  await writeFile(packagePath, packageText);
  const getter = load("apps/desktop/src/project-file.ts").exports;
  const found = await getter.findDocument(dir);
  assert.equal(getter.projectPathFromDescriptor(found.data, found.path), dir);
  await getter.validateEntry(dir, found.data.entry);
  assert.equal(found.data.id, "fixture");
  assert.equal(await readFile(packagePath, "utf8"), packageText);
  assert.equal(await readFile(descriptor, "utf8"), document);
  assert.deepEqual((await readdir(dir)).sort(), ["fixture.orbital", "index.tsx", "marker-fixture.js", "package.json"]);
  assert.throws(() => getter.parseProjectFile(JSON.stringify({ ...found.data, entry: "../outside.ts" }), descriptor), /relative/);
});
