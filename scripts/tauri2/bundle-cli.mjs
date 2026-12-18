/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { cutoverIdentifier, cutoverProduct, identifier, smokeIdentifier } from "./launch.mjs";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const transport = path("../../apps/desktop-tauri2/sidecar/cli-transport.ts");
const contract = process.argv.includes("--contract");
const smoke = process.argv.includes("--smoke");
const cutover = process.argv.includes("--cutover");
if (smoke && cutover) throw new Error("Conflicting CLI identities");
const profile = smoke ? smokeIdentifier : cutover ? cutoverIdentifier : identifier;
const command = cutover ? "diffusion" : smoke ? "orbital-smoke" : "orbital";
const byokPath = path("../../apps/desktop-tauri2/sidecar/byok-path.ts");

function replace(source, expected, replacement) {
  if (source.split(expected).length !== 2) throw new Error("Tauri CLI integration no longer matches the shared CLI");
  return source.replace(expected, replacement);
}

await build({
  entryPoints: [path("../../apps/cli/src/index.ts")],
  outfile: "orbital-cli.mjs",
  bundle: true,
  define: { ORBITAL_TAURI2_SMOKE: JSON.stringify(smoke), ORBITAL_TAURI2_CUTOVER: JSON.stringify(cutover) },
  platform: "node",
  format: "esm",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  plugins: [{
    name: "tauri-cli-transport",
    setup(build) {
      build.onLoad({ filter: /\/apps\/cli\/src\/(index|cli-client|mcp-proxy|byok-client)\.ts$/ }, async ({ path }) => {
        let source = await readFile(path, "utf8");
        if (path.endsWith("/index.ts")) {
          if (!cutover) source = replace(source, '.name("diffusion")', `.name(${JSON.stringify(command)})`);
          source = replace(source, "Agents that speak Streamable HTTP should use ${MCP_URL} directly.",
            `Copy the MCP configuration from ${cutover ? cutoverProduct : "Orbital Studio"} for other agents.`);
          source = replace(source, `  const abs = resolve(ref);
  if (existsSync(abs)) return abs;
  if (isAbsolute(ref)) fail(\`File not found: \${abs}\`);
  return ref;`, '  return ref.replace(/^\\.\\//, "");');
          source = replace(source, '.action(() => runProxy().catch(appError));',
            '.option("--byok", "Use the private BYOK session")\n  .action((options) => runProxy(options.byok).catch(appError));');
          if (contract) source = replace(source, 'program.parse(argv, { from: "node" });', `
const commands = Object.fromEntries(program.commands.map((cmd) => {
  const name = cmd.name();
  const schema = name === "mcp" ? null : z.toJSONSchema(toolByName(name).input, { io: "input", unrepresentable: "any" });
  return [name, {
    help: cmd.helpInformation(), alias: cmd.alias(), schema,
    args: cmd.registeredArguments.map((arg) => ({ name: arg.name(), required: arg.required, choices: arg.argChoices })),
    options: cmd.options.map((opt) => ({
      long: opt.long, short: opt.short, value: opt.required,
      variadic: opt.variadic, numeric: opt.parseArg === numeric
    }))
  }];
}));
const defaults = Object.fromEntries(toolByName("generate").input.shape.provider.unwrap().options.map((id) => [id, byokDefaultModel(id).id]));
console.log(JSON.stringify({ version, help: program.helpInformation(), commands, defaults }));
`);
          return { loader: "ts", contents: source };
        }
        if (path.endsWith("/byok-client.ts")) {
          source = replace(source, "return byokSocketPaths().socket;", "return tauriByokSocketPath();");
          return { loader: "ts", contents: `import { tauriByokSocketPath } from ${JSON.stringify(byokPath)};\n${source}` };
        }
        source = replace(source, "new StreamableHTTPClientTransport(new URL(MCP_URL))", "tauriTransport()");
        if (path.endsWith("/cli-client.ts")) {
          source = replace(source, "if (!socketExists(byokSocketPath()) && (await launchApp(true))) await waitForSocket();\n  return connectSocket();",
            'return connectSocket().catch(() => { throw new Error("Open AI Providers in Orbital Studio to start the private BYOK socket."); });');
          const start = source.indexOf("function launchWin32(");
          const end = source.indexOf("/**\n * Bridges the cold-start gap", start);
          if (start === -1 || end === -1) throw new Error("Cannot isolate the Tauri CLI launcher");
          source = source.slice(0, start) + `export function launchApp(background: boolean): Promise<boolean> {
  if (process.platform !== "darwin") return Promise.resolve(false);
  const args = background ? ["-g", "-b", ${JSON.stringify(profile)}, "--args", "--hidden"] : ["-b", ${JSON.stringify(profile)}];
  return new Promise((res) => execFile("open", args, (err) => res(!err)));
}

` + source.slice(end);
          source = replace(source, 'export const APP_NAME = "Diffusion Studio";',
            `export const APP_NAME = ${JSON.stringify(cutover ? cutoverProduct : "Orbital Studio")};`);
        } else {
          if (!cutover) {
            source = replace(source, 'restart diffusion mcp.', `restart ${command} mcp.`);
            source = source.replaceAll("[diffusion mcp]", `[${command} mcp]`);
          }
          const start = source.indexOf("  if (supportsByokSocket()");
          const end = source.indexOf("  return { transport: tauriTransport()", start);
          if (start === -1 || end === -1) throw new Error("Cannot isolate the Tauri CLI transport");
          source = source.slice(0, start) + `  if (byok) {
    const socket = byokSocketPath();
    validateByokSocket(socket);
    return { transport: socketTransport(socket), privateSocket: true };
  }
` + source.slice(end);
          source = replace(source, "chooseUpstream():", "chooseUpstream(byok = false):");
          source = replace(source, "runProxy():", "runProxy(byok = false):");
          source = replace(source, "    await ping();", "    if (!byok) await ping();");
          source = replace(source, "await chooseUpstream();", "await chooseUpstream(byok);");
        }
        return { loader: "ts", contents: `import { tauriTransport } from ${JSON.stringify(transport)};\n${source}` };
      });
    },
  }],
});
