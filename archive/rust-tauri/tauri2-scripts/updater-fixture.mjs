import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const driver = args.length === 3 && args[0] === "--hidden" && args[1] === "--driver" &&
  isAbsolute(args[2]) ? args[2] : null;
if (process.platform !== "darwin" || (!driver && args.length &&
    (args.length !== 1 || !["--hidden", "--check"].includes(args[0])))) {
  throw new Error("Usage on macOS: node scripts/tauri2/updater-fixture.mjs [--hidden [--driver /absolute/path.swift]|--check]");
}

const source = fileURLToPath(new URL("../../", import.meta.url));
const root = mkdtempSync("/private/tmp/orbital-updater-");
const host = join(root, "apps/desktop-tauri2");
const staging = join(root, "updates");
const env = {
  PATH: process.env.PATH,
  HOME: join(root, "home"),
  CFFIXED_USER_HOME: join(root, "home"),
  TMPDIR: join(root, "tmp"),
  CARGO_HOME: join(root, "cargo"),
  ORBITAL_UPDATER_FIXTURE_ROOT: root,
};

const payload = Buffer.from("synthetic updater fixture");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "jwk" }).x;
const signed = (domain, bytes) => sign(null, Buffer.concat([Buffer.from(domain), bytes]), privateKey)
  .toString("base64");

let envelope;
const server = createServer((request, response) => {
  const body = request.method === "GET" &&
    (request.url === "/manifest" ? envelope : request.url === "/payload" ? payload : null);
  if (!body) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Length": body.length, Connection: "close" }).end(body);
});

try {
  for (const path of [env.HOME, env.TMPDIR, staging, join(root, "profile"), join(host, "web")]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  const copy = (path) => cpSync(join(source, path), join(root, path), {
    recursive: true,
    filter: (file) => !/(^|\/)(target|gen|node_modules|\.git)(\/|$)/.test(file),
  });
  for (const path of ["Cargo.toml", "Cargo.lock", "build.rs", "tauri.conf.json",
    "capabilities", "icons", "native-compile", "native-edit", "src"]) {
    copy(`apps/desktop-tauri2/${path}`);
  }
  copy("packages/desktop-host/assets/tray");
  copy("rust/Cargo.toml");
  copy("rust/crates");

  const registry = join(env.CARGO_HOME, "registry");
  mkdirSync(registry, { recursive: true, mode: 0o700 });
  for (const cache of ["index", "cache"]) {
    const cratesIo = "index.crates.io-1949cf8c6b5b557f";
    cpSync(join(homedir(), ".cargo", "registry", cache, cratesIo), join(registry, cache, cratesIo), {
      recursive: true,
      filter: (file) => !/(^|\/)(\.git|config\.toml|credentials(?:\.toml)?)(\/|$)/.test(file),
    });
  }

  const config = JSON.parse(readFileSync(join(host, "tauri.conf.json"), "utf8"));
  config.identifier = "studio.diffusion.orbital.tauri2.updater-fixture";
  config.productName = "Orbital Updater Fixture";
  config.app.windows = config.app.windows.map((window) => ({
    ...window, title: config.productName, incognito: true,
  }));
  config.app.security.csp = "default-src 'none'; script-src 'self'; connect-src 'none'";
  config.bundle = { active: false };
  writeFileSync(join(host, "tauri.conf.json"), JSON.stringify(config));
  writeFileSync(join(host, "web/index.html"), "<!doctype html><html lang=en><meta charset=utf-8><title>Orbital Updater Fixture</title><h1>Orbital Updater Fixture</h1>");

  const target = join(root, "target");
  for (const ancestor of ["/", "/private", "/private/tmp"]) {
    if (["config", "config.toml"].some((name) => existsSync(join(ancestor, ".cargo", name)))) {
      throw new Error("An ancestor contains Cargo configuration.");
    }
  }
  execFileSync("cargo", ["build", "--offline", "--locked", "--features", "updater-fixture"], {
    cwd: host, stdio: "inherit", env: {
      ...env, CARGO_TARGET_DIR: target, SKIP_SIGN: "1",
      RUSTUP_HOME: join(homedir(), ".rustup"),
    },
  });
  const executable = join(target, "debug/orbital-desktop-tauri2");
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", executable]);
  execFileSync("/usr/bin/codesign", ["--verify", executable]);

  const appEnv = {
    ...env, ORBITAL_UPDATER_FIXTURE_PORT: "32768",
    ORBITAL_UPDATER_FIXTURE_PUBLIC_KEY: Buffer.from(key, "base64url").toString("base64"),
  };
  execFileSync(executable, ["--updater-fixture-preflight"], { env: appEnv, stdio: "inherit" });
  if (args[0] === "--check") {
    console.log("Updater fixture preflight passed.");
  } else {
    await runFixture(executable, appEnv);
  }
} finally {
  server.close();
  rmSync(root, { recursive: true });
}

async function runFixture(executable, appEnv) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const hash = createHash("sha256").update(payload).digest();
  const manifest = Buffer.from(JSON.stringify({
    version: "999.0.0", os: "macos", arch: process.arch === "arm64" ? "aarch64" : "x86_64",
    channel: "local", expires: Math.floor(Date.now() / 1000) + 300, size: payload.length,
    url: `http://127.0.0.1:${port}/payload`, sha256: hash.toString("base64"),
    signature: signed("S20 payload SHA-256\0", hash),
  }));
  envelope = Buffer.from(JSON.stringify({
    manifest: manifest.toString("base64"),
    signature: signed("S20 manifest\0", manifest),
  }));
  const app = spawn(executable, args.slice(0, 1), {
    stdio: "inherit", env: { ...appEnv, ORBITAL_UPDATER_FIXTURE_PORT: String(port) },
  });
  const stop = () => app.kill("SIGTERM");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const exited = new Promise((resolve, reject) => {
      app.once("error", reject);
      app.once("exit", (code, signal) => resolve({ code, signal }));
    });
    // Observe spawn failure even while the GUI driver is active.
    exited.catch(() => {});
    if (driver) {
      const drive = promisify(execFile)("/usr/bin/swift",
        [driver, String(app.pid), executable, root, String(payload.length)], {
          env: { ...env, CLANG_MODULE_CACHE_PATH: join(root, "swift-cache") },
          timeout: 90_000,
        });
      try {
        const { stdout } = await drive;
        process.stdout.write(stdout);
      } catch (error) {
        stop();
        await exited.catch(() => {});
        throw error;
      }
    }
    const { code, signal } = await exited;
    if (code !== 0 && (driver || signal !== "SIGTERM")) throw new Error("Updater fixture exited unsuccessfully.");
    const receipt = readFileSync(join(staging, "fixture-install.receipt"), "utf8");
    if (receipt !== "verified fixture update\n") throw new Error("The fixture install receipt is invalid.");
    console.log(receipt.trim());
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
