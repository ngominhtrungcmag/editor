/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, loadRepository } from "./lint.mjs";
import * as policy from "./policy.mjs";

const repo = loadRepository();
// Test mutations against the actual declared wire/typed maps, with only the
// relevant source file(s). A separate test scans the entire checked-out tree.
const contractPaths = [
  policy.mainContract, policy.mainContractAlias, policy.dapiContract, policy.preload, "packages/reconciler/src/evaluate.ts",
  "packages/desktop-host/src/edit-types.ts", policy.browserHelperTypes, policy.browserHelper,
];
function fixtures(...files) {
  const map = new Map([...repo.entries()].filter(([file]) => file.endsWith("/package.json") || contractPaths.includes(file)));
  for (const [file, text] of files) map.set(file, text);
  return map;
}
function expectRule(map, code, detail) {
  const { diagnostics } = analyze(map);
  assert.ok(diagnostics.some((d) => d.code === code && (!detail || d.message.includes(detail))),
    `Expected ${code}: ${detail ?? ""}; got ${JSON.stringify(diagnostics)}`);
}
function expectClear(map) {
  assert.deepEqual(analyze(map).diagnostics, []);
}
const web = "apps/web/src/architecture-fixture.ts";
const main = "apps/desktop/src/architecture-fixture.ts";

test("checked-out production tree obeys reviewed architecture and contract maps", () => {
  const result = analyze(repo);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.sourceCount > 100);
  assert.ok(result.graph.includes("apps/web -> packages/runtime"));
});

test("reject renderer imports into Node, Electron, main credentials and pure helper outside its one reviewed importer", () => {
  for (const statement of [
    'import fs from "node:fs";',
    'export * from "child_process";',
    'import { ipcRenderer } from "electron";',
    'import "@orbital/agent-chat/host";',
    'import("@orbital/dapi/byok-socket");',
    'import "@orbital/ai-providers";',
    'import "@anthropic-ai/claude-agent-sdk";',
    'import "../../desktop/src/credentials/vault";',
    'import "../../desktop/src/main";',
    'import "@desktop-host/ai-providers/gateway";',
    'import "../../desktop/src/voicestudio/semantic-listen";',
  ]) {
    const codes = analyze(fixtures([web, statement])).diagnostics.map((d) => d.code);
    assert.ok(codes.some((code) => ["ARCH002", "ARCH004"].includes(code)), statement + JSON.stringify(codes));
  }
});

test("browser contracts, public runtime and catalog exports pass; browser-only leaf rejects Node transitively", () => {
  expectClear(fixtures([web, 'import { MAIN_CHANNELS } from "@desktop-host/main-channels"; import "@orbital/runtime"; import "@orbital/dapi";']));
  expectClear(fixtures(["packages/dapi/src/fixture.ts", 'import "@orbital/ai-providers/catalog"; import "@orbital/ai-providers/source";']));
  expectRule(fixtures(["packages/runtime/src/fixture.ts", 'import fs from "node:fs";']), "ARCH004");
  expectRule(fixtures(["packages/agent-chat/src/fixture.ts", 'export * from "./host/index";']), "ARCH004");
});

test("a manifest-only cross-package dependency and a source edge fail the explicit graph", () => {
  const path = "packages/runtime/package.json";
  const value = JSON.parse(repo.get(path));
  value.dependencies = { ...value.dependencies, "@orbital/agent-runtime": "*" };
  expectRule(fixtures([path, JSON.stringify(value)]), "ARCH002");
  expectRule(fixtures(["packages/encoder/src/fixture.ts", 'import "@orbital/agent-runtime";']), "ARCH002");
});

test("computed renderer loader, raw bridge alias/destructuring, raw channels and inline bypass fail", () => {
  for (const text of [
    'const specifier = "node:fs"; import(specifier);',
    'const specifier = "fs"; require(specifier);',
  ]) expectRule(fixtures([web, text]), "ARCH004");
  for (const text of [
    'window.desktop?.send("main:request", {});',
    'window.desktop?.["on"]("dapi:call", () => {});',
    'const raw = window.desktop; raw.send("invented", {});',
    'const { desktop } = window; desktop.send("invented", {});',
    'const op = "send"; window.desktop?.[op]("invented", {});',
  ]) expectRule(fixtures([web, text]), "IPC001");
  expectRule(fixtures([web, '// architecture-ignore: allow this\nimport "node:fs";']), "ARCH003");
  expectRule(fixtures([main, 'import { ipcMain } from "electron"; ipcMain.on("invented", () => {});']), "IPC001");
});

test("reviewed logical channels and statically bounded choices pass; literals, wrong direction, or forged casts fail", () => {
  expectClear(fixtures([web, 'import { MAIN_CHANNELS } from "@desktop-host/main-channels"; mainBridge.call(MAIN_CHANNELS.CREDENTIALS_STATUS, undefined); mainBridge.handle(MAIN_CHANNELS.APP_SETTINGS, () => {}); const channel = okay ? MAIN_CHANNELS.PROJECTS_GET : MAIN_CHANNELS.PROJECTS_RESOLVE; mainBridge.call(channel, {});']));
  for (const text of [
    'mainBridge.call("credentials:status", undefined);',
    'mainBridge.call(MAIN_CHANNELS.APP_SETTINGS, undefined);',
    'mainBridge.handle(MAIN_CHANNELS.CREDENTIALS_STATUS, () => {});',
    'mainBridge.call(MAIN_CHANNELS.NOT_REGISTERED, undefined);',
    'mainBridge.call(MAIN_CHANNELS.CREDENTIALS_STATUS as any, undefined);',
    'const channel = userInput; mainBridge.call(channel, {});',
  ]) expectRule(fixtures([web, 'import { MAIN_CHANNELS } from "@desktop-host/main-channels"; ' + text]), "IPC004");
});

test("new unmapped IPC names, broadened preload wire sets, and altered project module map fail", () => {
  const main = repo.get(policy.mainContract).replace('APP_OPEN_EXTERNAL: "app:open-external",', 'APP_OPEN_EXTERNAL: "app:open-external", NEW_CHANNEL: "new:channel",');
  expectRule(fixtures([policy.mainContract, main]), "IPC002");
  const pre = repo.get(policy.preload).replace("DAPI_WIRE.PROGRESS]);", 'DAPI_WIRE.PROGRESS, "new:wire"]);');
  expectRule(fixtures([policy.preload, pre]), "IPC005");
  const exposure = repo.get(policy.preload).replace("  send,\n", "  send: ipcRenderer.send,\n");
  expectRule(fixtures([policy.preload, exposure]), "IPC005");
  expectRule(fixtures([policy.rendererMainBridge, 'window.desktop.send("main:request", {});']), "IPC003");
  const evaluator = repo.get("packages/reconciler/src/evaluate.ts").replace("'solid-js': solid,", "'solid-js': solid, 'node:fs': injected,");
  expectRule(fixtures(["packages/reconciler/src/evaluate.ts", evaluator]), "ARCH006");
});

test("project coordinator rejects an implicit agent/provider/installer/process or network action", () => {
  const file = "apps/web/src/projects/fixture.ts";
  expectRule(fixtures([file, 'import "@orbital/agent-chat/host";']), "ARCH005");
  expectRule(fixtures([file, 'import { MAIN_CHANNELS } from "@desktop-host/main-channels"; mainBridge.call(MAIN_CHANNELS.BYOK_GENERATE, {});']), "ARCH005");
  expectRule(fixtures([file, 'fetch("https://fixture.invalid");']), "ARCH005");
  expectRule(fixtures(["apps/desktop/src/project-file.ts", 'import { spawn } from "node:child_process"; spawn("npm", ["install"]);']), "ARCH005");
  expectClear(fixtures([file, 'import { MAIN_CHANNELS } from "@desktop-host/main-channels"; mainBridge.call(MAIN_CHANNELS.PROJECTS_GET, {dir});']));
});

test("the one transitional pure helper may use speech types, not its implementation or Node", () => {
  expectClear(fixtures([policy.browserHelper, 'import type { TranscriptModel } from "./speech"; export const normalize = (value: TranscriptModel) => value;']));
  expectRule(fixtures([policy.browserHelper, 'import { createVoiceStudioSpeechClient } from "./speech";']), "ARCH004");
  expectRule(fixtures([policy.browserHelper, 'import fs from "node:fs";']), "ARCH004");
  expectRule(fixtures([web, 'import "../../desktop/src/voicestudio/semantic-listen";']), "ARCH002");
});
