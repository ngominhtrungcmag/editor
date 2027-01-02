#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** Source-only architecture guard. It parses source; it never executes project source,
 * evaluates user code, resolves Electron at runtime or makes a provider call. */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as policy from "./policy.mjs";

const defaultRoot = fileURLToPath(new URL("../../", import.meta.url));
const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|\/(?:__tests__|__fixtures__)\/)/;
const builtin = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));
const source = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const literal = (node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;
const name = (node) => node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;
const children = (root, cb) => { const walk = (node) => { cb(node); ts.forEachChild(node, walk); }; walk(root); };
const unwrap = (n) => {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n))) n = n.expression;
  return n;
};
const prop = (node) => {
  if (node && ts.isPropertyAccessExpression(node)) return [node.expression, node.name.text];
  if (node && ts.isElementAccessExpression(node)) return [node.expression, literal(node.argumentExpression)];
  return [];
};
function reference(node) {
  node = unwrap(node);
  if (node && ts.isIdentifier(node)) return node.text;
  const [receiver, member] = prop(node);
  const base = receiver && reference(receiver);
  return base && member ? `${base}.${member}` : undefined;
}
function declaration(root, symbol, predicate) {
  let found;
  children(root, (n) => { if (!found && predicate(n) && name(n.name) === symbol) found = n; });
  return found;
}
function objectVariable(ast, key) {
  const node = declaration(ast, key, ts.isVariableDeclaration);
  const value = unwrap(node?.initializer);
  return value && ts.isObjectLiteralExpression(value) ? value : undefined;
}
function entries(node) {
  return node?.properties.map((entry) => [name(entry.name), ts.isPropertyAssignment(entry) && name(entry.initializer)]) ?? [];
}
function getModuleRefs(ast) {
  const refs = [];
  children(ast, (node) => {
    const add = (specifier) => refs.push({ specifier, node });
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(name(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(name(node.moduleReference.expression));
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(name(node.argument.literal));
    } else if (ts.isCallExpression(node)) {
      const callee = reference(node.expression);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || ["require", "require.resolve", "module.require", "window.require", "globalThis.require"].includes(callee)) {
        add(literal(node.arguments[0]));
      }
    }
  });
  return refs;
}

export function loadRepository(root = defaultRoot) {
  const files = new Map();
  function walk(dir) {
    for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = posix.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && SOURCE.test(file) && !TEST.test(file)) files.set(file, readFileSync(resolve(root, file), "utf8"));
    }
  }
  for (const base of ["apps", "packages"]) {
    for (const entry of readdirSync(resolve(root, base), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = `${base}/${entry.name}`;
      if (existsSync(resolve(root, dir, "package.json"))) files.set(`${dir}/package.json`, readFileSync(resolve(root, dir, "package.json"), "utf8"));
      if (existsSync(resolve(root, dir, "src"))) walk(`${dir}/src`);
    }
  }
  return files;
}

function rootName(specifier) {
  return specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
}
function exportedPath(exports, key) {
  const value = typeof exports === "string" ? (key === "." ? exports : undefined) : exports?.[key];
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.types ?? value.import ?? value.default ?? value.node;
}

export function analyze(files, { requireContracts = true } = {}) {
  const diagnostics = [], modules = new Map(), asts = new Map(), graph = new Set();
  const report = (file, code, message, node) => {
    const ast = asts.get(file);
    const offset = node && ast ? ast.getLineAndCharacterOfPosition(node.getStart(ast)) : { line: 0, character: 0 };
    diagnostics.push({ file, line: offset.line + 1, column: offset.character + 1, code, message });
  };
  for (const [file, text] of files) {
    if (file.endsWith("/package.json")) {
      const owner = policy.layer(file);
      const manifest = JSON.parse(text);
      if (manifest.name) modules.set(manifest.name, { owner, manifest });
      if (!Object.hasOwn(policy.layerEdges, owner)) report(file, "ARCH001", `Unreviewed workspace "${owner}". Add its allowed dependency edges to policy.mjs.`);
    } else {
      asts.set(file, source(file, text));
      if (!Object.hasOwn(policy.layerEdges, policy.layer(file))) report(file, "ARCH001", "Unreviewed source layer. Add it to policy.mjs before adding code.");
    }
  }
  const resolveFile = (base) => {
    const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".d.ts"].map((ext) => base + ext),
      ...["index.ts", "index.tsx", "index.js"].map((file) => posix.join(base, file))];
    if (/\.[cm]?js$/.test(base)) candidates.push(base.replace(/\.[cm]?js$/, ".ts"));
    return candidates.find((candidate) => asts.has(candidate) || files.has(candidate)) ?? base;
  };
  const resolveModule = (file, specifier) => {
    if (specifier.startsWith(".")) return resolveFile(posix.normalize(posix.join(posix.dirname(file), specifier)));
    if (specifier.startsWith("@/")) return resolveFile("apps/web/src/" + specifier.slice(2));
    if (specifier.startsWith("@desktop-host/")) return resolveFile("packages/desktop-host/src/" + specifier.slice("@desktop-host/".length));
    const pkg = modules.get(rootName(specifier));
    if (pkg) {
      const suffix = specifier.slice(rootName(specifier).length);
      const exp = exportedPath(pkg.manifest.exports, suffix ? "." + suffix : ".");
      if (exp) return resolveFile(posix.join(pkg.owner, exp));
      return suffix ? undefined : pkg.owner;
    }
  };
  const checkEdge = (file, target, node) => {
    const from = policy.layer(file), to = policy.layer(target);
    if (!from || !to || from === to) return;
    if (file === policy.browserHelperImporter && target === policy.browserHelper) {
      graph.add(`${from} -> ${to} (reviewed pure helper only)`);
      return;
    }
    graph.add(`${from} -> ${to}`);
    if (!policy.layerEdges[from]?.includes(to)) report(file, "ARCH002", `Unreviewed dependency ${from} -> ${to}. Use an existing shared contract or explicitly review the layer edge in policy.mjs.`, node);
  };
  for (const [pkgName, { owner, manifest }] of modules) {
    for (const specifier of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies, ...manifest.devDependencies })) {
      const dependency = modules.get(specifier);
      if (dependency) checkEdge(`${owner}/package.json`, dependency.owner);
      else if (specifier.startsWith("@orbital/")) report(`${owner}/package.json`, "ARCH002", `Unknown internal dependency "${specifier}" in "${pkgName}".`);
      else if (specifier === "@diffusionstudio/api-contract" && !policy.externalContractUsers.has(owner)) report(`${owner}/package.json`, "ARCH002", "Unreviewed dependency on the upstream API contract.");
    }
  }
  for (const [file, ast] of asts) {
    const isBrowser = policy.browserSafe(file);
    // Parse comments rather than accepting a file-local suppression mechanism. This
    // check is independent from ESLint's disable directives.
    const comments = /(?:^\s*\/\/[^\n]*|\/\*[\s\S]*?\*\/)/gm;
    for (const match of ast.text.matchAll(comments)) {
      if (/(?:architecture|poteto|boundary)[-_: ](?:ignore|disable|skip)|eslint-disable[^\n]*(?:architecture|poteto)/i.test(match[0]))
        report(file, "ARCH003", "Architecture rules have no inline suppression; propose a reviewed policy change.");
    }
    for (const { specifier, node } of getModuleRefs(ast)) {
      if (!specifier) {
        if (isBrowser) report(file, "ARCH004", "Computed import/require is not reviewed in renderer/shared browser code. Use a static import to a browser-safe module.", node);
        continue;
      }
      const target = resolveModule(file, specifier);
      if (target) checkEdge(file, target, node);
      else if (specifier.startsWith("@orbital/") || specifier.startsWith("@desktop-host/") || specifier.startsWith("@/")) {
        report(file, "ARCH002", `Unknown internal import "${specifier}". Use an exported or shared module.`, node);
      } else if (specifier === "@diffusionstudio/api-contract" && !policy.externalContractUsers.has(policy.layer(file))) {
        report(file, "ARCH002", "Unreviewed dependency on upstream API contracts.", node);
      }
      const nodeModule = specifier.startsWith("node:") || builtin.has(specifier) || builtin.has(specifier.split("/")[0]);
      const nativeModule = /\.node$/.test(specifier) || policy.hostOnlyDependencies.some((dependency) =>
        dependency.endsWith("/") ? specifier.startsWith(dependency) : specifier === dependency || specifier.startsWith(dependency + "/"));
      const targetCode = target && (SOURCE.test(target) || !posix.extname(target));
      const reviewedTypeOnly = file === policy.browserHelper && target === policy.browserHelperTypes &&
        ts.isImportDeclaration(node) && node.importClause?.isTypeOnly;
      if (isBrowser && (nodeModule || nativeModule || (targetCode && !policy.browserSafe(target) && !reviewedTypeOnly))) {
        report(file, "ARCH004", `Renderer/browser-safe code cannot import "${specifier}" (${target ?? "host/native module"}). Use an approved typed bridge or browser-safe export.`, node);
      }
      if (policy.projectCoordinator(file) && (policy.privilegedProjectTarget(target) || ["@anthropic-ai/claude-agent-sdk", "@modelcontextprotocol/sdk", "ws"].some((dep) => specifier === dep || specifier.startsWith(dep + "/")) ||
          (["node:child_process", "child_process"].includes(specifier) && file !== "apps/desktop/src/projects.ts"))) {
        report(file, "ARCH005", `Project-open coordinator cannot import privileged module "${specifier}". Move explicit agent/provider/install actions behind their consent flow.`, node);
      }
      if (specifier === "electron" && ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        for (const binding of node.importClause.namedBindings.elements) {
          const id = (binding.propertyName ?? binding.name).text;
          if (id === "ipcRenderer" && file !== policy.preload ||
              id === "ipcMain" && ![policy.mainBridge, policy.hostDapiBridge].includes(file) ||
              id === "contextBridge" && file !== policy.preload) {
            report(file, "IPC001", `Raw ${id} import is restricted to the reviewed bridge.`, binding);
          }
        }
      }
    }
  }

  // Contract constants and direction maps are parsed with the same AST as callers.
  const contract = asts.get(policy.mainContract);
  const dapi = asts.get(policy.dapiContract);
  const mainChannels = objectVariable(contract ?? source("", ""), "MAIN_CHANNELS");
  const channels = new Set();
  const wireMap = new Map();
  if (requireContracts) {
    for (const [ast, file, key, expected] of [
      [contract, policy.mainContract, "MAIN_WIRE", policy.mainWire],
      [dapi, policy.dapiContract, "DAPI_WIRE", policy.dapiWire],
    ]) {
      const actual = objectVariable(ast ?? source("", ""), key);
      for (const [member, value] of entries(actual)) wireMap.set(`${key}.${member}`, value);
      if (!actual || entries(actual).length !== Object.keys(expected).length ||
          entries(actual).some(([member, value]) => !member || value !== expected[member])) {
        report(file, "IPC002", `Unreviewed ${key} values. Update the reviewed wire contract and compatibility tests deliberately.`, actual);
      }
    }
    if (!mainChannels) report(policy.mainContract, "IPC002", "Missing logical IPC channel definitions.");
    const values = new Set();
    for (const [key, value] of entries(mainChannels)) {
      if (!key || !value || channels.has(key) || values.has(value)) report(policy.mainContract, "IPC002", `Invalid or duplicate logical channel "${key ?? value}".`, mainChannels);
      channels.add(key); values.add(value);
    }
  } else {
    Object.keys(policy.mainWire).forEach((key) => wireMap.set(`MAIN_WIRE.${key}`, policy.mainWire[key]));
    Object.keys(policy.dapiWire).forEach((key) => wireMap.set(`DAPI_WIRE.${key}`, policy.dapiWire[key]));
  }
  function directionMap(mapName) {
    const alias = contract && declaration(contract, mapName, ts.isTypeAliasDeclaration);
    const members = alias?.type && ts.isTypeLiteralNode(alias.type) ? alias.type.members : [];
    const result = new Set();
    for (const entry of members) {
      const key = entry.name && ts.isComputedPropertyName(entry.name) && reference(entry.name.expression);
      if (typeof key !== "string" || !key.startsWith("MAIN_CHANNELS.") || !channels.has(key.slice(14)) || result.has(key.slice(14))) {
        report(policy.mainContract, "IPC002", `Invalid or duplicate entry in ${mapName}; reference a logical MAIN_CHANNELS member.`, entry);
      } else result.add(key.slice(14));
    }
    if (requireContracts && !alias) report(policy.mainContract, "IPC002", `Missing ${mapName} direction map.`);
    return result;
  }
  const requests = directionMap("MainRequestMap"), events = directionMap("MainEventMap");
  if (requireContracts) for (const key of channels) {
    if (requests.has(key) === events.has(key)) report(policy.mainContract, "IPC002", `Logical channel "${key}" must belong to exactly one typed request/event map.`, mainChannels);
  }

  function channelSet(ast, node, seen = new Set()) {
    if (!node || seen.has(node)) return null;
    seen = new Set(seen).add(node);
    // Casts can lie about a channel; only transparent parentheses are optional.
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return channelSet(ast, node.expression, seen);
    const ref = reference(node);
    if (ref?.startsWith("MAIN_CHANNELS.") && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) return [ref.slice(14)];
    if (ts.isConditionalExpression(node)) {
      const left = channelSet(ast, node.whenTrue, seen), right = channelSet(ast, node.whenFalse, seen);
      return left && right ? [...left, ...right] : null;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = declaration(ast, node.expression.text, ts.isFunctionDeclaration);
      if (!fn?.body || seen.has(fn)) return null;
      const calls = [];
      let invalid = false;
      const inspect = (inner) => {
        if (inner !== fn.body && ts.isFunctionLike(inner)) return;
        if (ts.isReturnStatement(inner)) {
          if (inner.expression?.kind !== ts.SyntaxKind.NullKeyword) {
            const values = channelSet(ast, inner.expression, new Set(seen).add(fn));
            if (!values) invalid = true;
            else calls.push(...values);
          }
        }
        ts.forEachChild(inner, inspect);
      };
      inspect(fn.body);
      return !invalid && calls.length ? calls : null;
    }
    if (!ts.isIdentifier(node)) return null;
    const matches = [];
    function fromType(type) {
      if (!type) return null;
      if (ts.isTypeQueryNode(type)) {
        const key = type.exprName.getText();
        return key.startsWith("MAIN_CHANNELS.") ? [key.slice(14)] : null;
      }
      if (ts.isUnionTypeNode(type)) {
        const all = type.types.map(fromType);
        return all.every(Boolean) ? all.flat() : null;
      }
      if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
        const typeName = type.typeName.text;
        if (typeName === "DeepLinkChannel") {
          return fromType(contract && declaration(contract, typeName, ts.isTypeAliasDeclaration)?.type);
        }
        const alias = declaration(ast, typeName, ts.isTypeAliasDeclaration);
        return alias ? fromType(alias.type) : null;
      }
      return null;
    }
    // Resolve only an in-scope typed parameter or constant. Two relevant dynamic
    // loops use tuple bindings with explicitly enumerated MAIN_CHANNELS members.
    for (let scope = node.parent; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope)) {
        const param = scope.parameters.find((p) => name(p.name) === node.text);
        if (param) return fromType(param.type);
      }
      if (ts.isForOfStatement(scope) && ts.isVariableDeclarationList(scope.initializer)) {
        const tuple = scope.initializer.declarations[0]?.name;
        const position = tuple && ts.isArrayBindingPattern(tuple) ? tuple.elements.findIndex((entry) => ts.isBindingElement(entry) && name(entry.name) === node.text) : -1;
        const array = unwrap(scope.expression);
        if (position >= 0 && ts.isArrayLiteralExpression(array)) {
          const options = array.elements.map((row) => ts.isArrayLiteralExpression(row) ? channelSet(ast, row.elements[position], seen) : null);
          return options.every(Boolean) ? options.flat() : null;
        }
      }
      if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) continue;
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement) || statement.getStart(ast) >= node.getStart(ast)) continue;
        for (const decl of statement.declarationList.declarations) {
          if (name(decl.name) === node.text) {
            if (!(statement.declarationList.flags & ts.NodeFlags.Const)) return null;
            matches.push(channelSet(ast, decl.initializer, seen) ?? fromType(decl.type));
          }
        }
      }
      if (matches.length) return matches.length === 1 ? matches[0] : null;
    }
    return null;
  }

  function importsMainChannels(ast, file) {
    const imports = ast.statements.filter(ts.isImportDeclaration);
    return imports.some((item) => {
      const target = resolveModule(file, literal(item.moduleSpecifier) ?? "");
      if (![policy.mainContract, policy.mainContractAlias].includes(target)) return false;
      const names = item.importClause?.namedBindings;
      return names && ts.isNamedImports(names) && names.elements.some((binding) => binding.name.text === "MAIN_CHANNELS" && (binding.propertyName ?? binding.name).text === "MAIN_CHANNELS");
    });
  }
  function wireRef(file, arg, allowed, node) {
    const key = reference(arg);
    if (!key || !wireMap.has(key) || !allowed.includes(key)) report(file, "IPC003", "Unreviewed raw IPC wire or direction. Use the typed MAIN_WIRE / DAPI_WIRE bridge.", node);
  }
  for (const [file, ast] of asts) {
    children(ast, (node) => {
      // Never let renderer components take an alias to the raw bridge. Existing
      // checks for desktop presence and the two non-IPC utilities are allowed.
      const presenceOf = (value, parent = value.parent) => parent && (
        ts.isIfStatement(parent) && parent.expression === value ||
        ts.isConditionalExpression(parent) && parent.condition === value ||
        ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken ||
        ts.isBinaryExpression(parent) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(parent.operatorToken.kind)
      );
      if (file.startsWith("apps/web/src/") && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          ["window.desktop", "globalThis.window.desktop"].includes(reference(node))) {
        let parent = node.parent;
        while (parent && (ts.isNonNullExpression(parent) || ts.isParenthesizedExpression(parent))) parent = parent.parent;
        const [, method] = prop(parent);
        const directUtility = ["platform", "getPathForFile"].includes(method);
        const rawBridge = [policy.rendererMainBridge, policy.rendererDapiBridge].includes(file) && ["send", "on"].includes(method);
        const presence = presenceOf(node, parent);
        // The one existing helper returns the desktop object solely for presence
        // tests. Check every use below, so it cannot become a raw IPC alias.
        const presenceHelper = file === "apps/web/src/lib/byok-mode.ts" && ts.isArrowFunction(node.parent) &&
          node.parent.body === node && ts.isVariableDeclaration(node.parent.parent) && name(node.parent.parent.name) === "desk";
        if (!directUtility && !rawBridge && !presence && !presenceHelper) report(file, "IPC001", "Raw desktop bridge alias/member access is forbidden; use typed mainBridge or the reviewed desktop utilities.", node);
      }
      if (file.startsWith("apps/web/src/") && ts.isIdentifier(node) && node.text === "mainBridge" &&
          !ts.isImportSpecifier(node.parent) &&
          !(ts.isVariableDeclaration(node.parent) && node.parent.name === node && file === policy.rendererMainBridge) &&
          !((ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) &&
            node.parent.expression === node && ["call", "handle"].includes(prop(node.parent)[1]))) {
        report(file, "IPC001", "Use imported mainBridge.call/handle directly; do not alias or expose the typed bridge.", node);
      }
      if (file === "apps/web/src/lib/byok-mode.ts" && ts.isIdentifier(node) && node.text === "desk" &&
          !(ts.isVariableDeclaration(node.parent) && node.parent.name === node) &&
          !(ts.isCallExpression(node.parent) && node.parent.expression === node && presenceOf(node.parent))) {
        report(file, "IPC001", "The legacy desk() helper is only for desktop-presence tests.", node);
      }
      if (file.startsWith("apps/web/src/") && ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) &&
          ["window", "globalThis.window"].includes(reference(node.initializer)) &&
          node.name.elements.some((element) => name(element.propertyName ?? element.name) === "desktop")) {
        report(file, "IPC001", "Do not alias/destructure the raw desktop IPC bridge.", node);
      }
      if (!ts.isCallExpression(node)) return;
      const ref = reference(node.expression);
      const [receiver, member] = prop(node.expression);
      const recv = reference(receiver);
      const typedCall = (recv === "mainBridge" || recv === "bridge" || (recv === "this" && file === policy.rendererMainBridge)) &&
        ["call", "handle", "emit"].includes(member);
      if (typedCall) {
        const arg = node.arguments[member === "emit" ? 1 : 0];
        const keys = channelSet(ast, arg);
        const expected = member === "emit" || (member === "handle" && file.startsWith("apps/web/")) ? events : requests;
        if (!importsMainChannels(ast, file) || !keys || (requireContracts && keys.some((key) => !expected.has(key)))) {
          report(file, "IPC004", "Logical IPC must use a reviewed MAIN_CHANNELS member of the correct request/event direction (or a statically bounded union).", node);
        }
        if (keys && policy.projectCoordinator(file) && keys.some((key) => /^(?:AGENT_|ACP_|BYOK_|CREDENTIALS_|APPLE_|LOCAL_ASR_|PRODUCTION_)/.test(key))) {
          report(file, "ARCH005", "Project-open coordinator cannot trigger agent/provider/install operations through IPC.", node);
        }
      }
      if (["window.desktop", "globalThis.window.desktop"].includes(recv) && ["send", "on", "invoke", "removeListener"].includes(member)) {
        if (![policy.rendererMainBridge, policy.rendererDapiBridge].includes(file))
          report(file, "IPC001", "Raw renderer IPC belongs only in lib/ipc.ts and dapi/bridge.ts.", node);
        else {
          const allowed = file === policy.rendererMainBridge
            ? (member === "send" ? ["MAIN_WIRE.REQUEST"] : ["MAIN_WIRE.RESPONSE", "MAIN_WIRE.EVENT"])
            : (member === "send" ? ["DAPI_WIRE.REPLY", "DAPI_WIRE.READY", "DAPI_WIRE.PROGRESS"] : ["DAPI_WIRE.CALL", "DAPI_WIRE.CANCEL"]);
          if (!["send", "on"].includes(member)) report(file, "IPC001", "Unsupported renderer bridge operation.", node);
          else wireRef(file, node.arguments[0], allowed, node);
        }
      }
      if (recv === "ipcMain" && ["on", "handle", "once", "handleOnce"].includes(member)) {
        if (![policy.mainBridge, policy.hostDapiBridge].includes(file)) report(file, "IPC001", "Raw main IPC listener belongs only in the host bridge.", node);
        else wireRef(file, node.arguments[0], file === policy.mainBridge ? ["MAIN_WIRE.REQUEST"] : ["DAPI_WIRE.REPLY", "DAPI_WIRE.READY", "DAPI_WIRE.PROGRESS"], node);
      }
      if (file === policy.preload && ["ALLOWED_RENDERER_TO_MAIN", "ALLOWED_MAIN_TO_RENDERER"].includes(recv) &&
          ["add", "delete", "clear"].includes(member)) report(file, "IPC005", "Preload wire allowlists must not be mutated.", node);
      if (recv === "ipcRenderer" || recv === "contextBridge") {
        if (file !== policy.preload) report(file, "IPC001", "Raw ipcRenderer/contextBridge access is preload-only.", node);
        else if (recv === "ipcRenderer" && !["send", "on", "removeListener"].includes(member)) report(file, "IPC001", "Unsupported raw preload IPC operation.", node);
      }
      if (member === "send" && (recv?.endsWith("webContents") || recv?.endsWith(".sender"))) {
        if (![policy.mainBridge, policy.hostDapiBridge].includes(file)) report(file, "IPC001", "Raw main-to-renderer send is restricted to the host bridge.", node);
        else wireRef(file, node.arguments[0], file === policy.mainBridge ? ["MAIN_WIRE.RESPONSE", "MAIN_WIRE.EVENT"] : ["DAPI_WIRE.CALL", "DAPI_WIRE.CANCEL"], node);
      }
      if (policy.projectCoordinator(file) && (["fetch", "globalThis.fetch", "window.fetch", "navigator.sendBeacon", "spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"].includes(ref) ||
          /(?:\.)(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)$/.test(ref ?? ""))) {
        // Existing read-only macOS file-provider metadata probe, not an installer.
        const knownProbe = file === "apps/desktop/src/projects.ts" && ref === "execFile" &&
          name(node.arguments[0]) === "/usr/bin/xattr" && ts.isArrayLiteralExpression(node.arguments[1]) &&
          reference(node.arguments[1].elements[1]) === "FILE_PROVIDER_ATTR" && name(node.arguments[1].elements[0]) === "-p";
        if (!knownProbe) report(file, "ARCH005", "Project-open coordinator cannot directly start a process or network request.", node);
      }
    });
  }
  if (requireContracts) {
    // The preload allowlist is deliberately closed; adding a wire means changing
    // the same reviewed protocol policy rather than a free-form string.
    const pre = asts.get(policy.preload);
    for (const [varName, expected] of [["ALLOWED_RENDERER_TO_MAIN", policy.toMain], ["ALLOWED_MAIN_TO_RENDERER", policy.toRenderer]]) {
      const decl = pre && declaration(pre, varName, ts.isVariableDeclaration);
      const init = unwrap(decl?.initializer);
      const array = init && ts.isNewExpression(init) && reference(init.expression) === "Set" && init.arguments?.[0];
      const actual = array && ts.isArrayLiteralExpression(array) ? array.elements.map(reference) : [];
      if (actual.length !== expected.length || !expected.every((key) => actual.includes(key)))
        report(policy.preload, "IPC005", `Preload ${varName} must match the reviewed wire allowlist in policy.mjs.`, decl);
    }
    if (pre) {
      const exposure = [];
      children(pre, (n) => { if (ts.isCallExpression(n) && reference(n.expression) === "contextBridge.exposeInMainWorld") exposure.push(n); });
      const object = exposure[0]?.arguments[1];
      const names = object && ts.isObjectLiteralExpression(object) ? object.properties.map((entry) => name(entry.name)) : [];
      const validBindings = object && ts.isObjectLiteralExpression(object) && object.properties.every((entry) =>
        name(entry.name) === "platform"
          ? ts.isPropertyAssignment(entry) && reference(entry.initializer) === "process.platform"
          : ts.isShorthandPropertyAssignment(entry));
      if (exposure.length !== 1 || literal(exposure[0]?.arguments[0]) !== "desktop" || !validBindings || names.length !== policy.bridgeMethods.length || !policy.bridgeMethods.every((key) => names.includes(key)))
        report(policy.preload, "IPC005", "The preload exposes only the reviewed desktop bridge surface.");
    } else report(policy.preload, "IPC005", "Missing audited preload.");
    const evaluatorFile = "packages/reconciler/src/evaluate.ts";
    const evaluator = asts.get(evaluatorFile);
    const modulesMap = evaluator && objectVariable(evaluator, "MODULES");
    const allowed = modulesMap?.properties.map((property) => name(property.name)) ?? [];
    if (allowed.length !== policy.evaluatedModuleNames.length || !policy.evaluatedModuleNames.every((key) => allowed.includes(key)))
      report(evaluatorFile, "ARCH006", "Project evaluator host-module map expanded. Review explicitly; this map is not a sandbox.");
  }
  return { diagnostics, graph: [...graph].sort(), sourceCount: asts.size };
}

export function run(root = defaultRoot) {
  const result = analyze(loadRepository(root));
  for (const { file, line, column, code, message } of result.diagnostics)
    console.error(`${file}:${line}:${column} [${code}] ${message}`);
  if (result.diagnostics.length) {
    console.error(`Architecture guardrails failed: ${result.diagnostics.length} finding(s).`);
    return 1;
  }
  console.log(`Architecture guardrails passed: ${result.sourceCount} production source files; ${result.graph.length} reviewed first-party edges.`);
  return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = run();
