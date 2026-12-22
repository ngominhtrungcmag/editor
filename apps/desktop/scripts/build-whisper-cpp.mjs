import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.env.ORBITAL_WHISPER_CPP_DIR;
const outDir = join(desktopDir, "dist", "tools", "asr");
const toolsDir = join(desktopDir, "dist", "tools");
const libDir = join(toolsDir, "lib");
const executableName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
const target = join(outDir, executableName);

function installBinary(binary) {
  // Homebrew and other package managers commonly expose whisper-cli through a
  // symlink. Remove a previous staged symlink before copying the real binary,
  // so a packaged app never points back to the developer's machine.
  if (resolve(binary) !== resolve(target)) rmSync(target, { force: true });
  cpSync(binary, target, { force: true, dereference: true });
  if (process.platform !== "darwin") return;
  mkdirSync(libDir, { recursive: true });
  const candidates = [join(dirname(binary), "..", "lib"), "/opt/homebrew/lib", "/usr/local/lib"];
  for (const name of ["libwhisper.1.dylib", "libggml.1.dylib", "libggml-base.1.dylib", "libomp.dylib"]) {
    const dependency = candidates.map((dir) => join(dir, name)).find(existsSync);
    const extra = name === "libomp.dylib" ? "/opt/homebrew/opt/libomp/lib/libomp.dylib" : undefined;
    if (dependency || (extra && existsSync(extra))) cpSync(dependency ?? extra, join(libDir, name), { force: true, dereference: true });
  }
  const staged = ["libwhisper.1.dylib", "libggml.1.dylib", "libggml-base.1.dylib", "libomp.dylib"]
    .map((name) => join(libDir, name)).filter(existsSync);
  for (const file of [target, ...staged]) {
    const linked = execFileSync("otool", ["-L", file], { encoding: "utf8" }).split(/\r?\n/).map((line) => line.trim().split(" ")[0]).filter(Boolean);
    for (const oldPath of linked) {
      const name = oldPath.split("/").pop();
      if (name && staged.some((candidate) => candidate.endsWith(`/${name}`)) && oldPath !== `@rpath/${name}`) {
        execFileSync("install_name_tool", ["-change", oldPath, `@rpath/${name}`, file]);
      }
    }
    if (file !== target) execFileSync("install_name_tool", ["-id", `@rpath/${file.split("/").pop()}`, file]);
  }
  const rpaths = execFileSync("otool", ["-l", target], { encoding: "utf8" });
  if (!rpaths.includes("@loader_path/../lib")) {
    execFileSync("install_name_tool", ["-add_rpath", "@loader_path/../lib", target]);
  }
  // install_name_tool invalidates copied Homebrew signatures. Sign each
  // dylib before the executable. A single --deep invocation can leave a
  // nested closure stale and macOS then kills the helper before main().
  for (const file of staged) execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "ignore" });
  execFileSync("codesign", ["--force", "--sign", "-", target], { stdio: "ignore" });
}

mkdirSync(outDir, { recursive: true });
if (!source) {
  const configured = process.env.ORBITAL_ASR_BINARY;
  let binary = configured && existsSync(configured) ? configured : null;
  if (!binary && !configured) {
    try {
      binary = execFileSync(process.platform === "win32" ? "where" : "which", [executableName], { encoding: "utf8" }).trim().split(/\r?\n/)[0] || null;
    } catch {
      binary = null;
    }
  }
  if (binary && existsSync(binary)) {
    installBinary(binary);
    console.log(`[local-asr] packaged existing helper ${binary} → ${target}`);
    process.exit(0);
  }
  console.log("[local-asr] No whisper.cpp source or helper found. Set ORBITAL_WHISPER_CPP_DIR or ORBITAL_ASR_BINARY before packaging.");
  process.exit(0);
}
if (!existsSync(source)) throw new Error(`ORBITAL_WHISPER_CPP_DIR does not exist: ${source}`);

const buildDir = join(source, "build-orbital");
const cmake = (...args) => execFileSync("cmake", args, { stdio: "inherit" });
cmake("-S", source, "-B", buildDir, "-DCMAKE_BUILD_TYPE=Release", "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_BUILD_EXAMPLES=ON");
cmake("--build", buildDir, "--config", "Release", "--target", "whisper-cli", "--parallel", "4");

const candidates = [
  join(buildDir, "bin", executableName),
  join(buildDir, "bin", "Release", executableName),
  join(buildDir, "examples", "main", executableName),
  join(buildDir, "examples", "main", "Release", executableName),
];
const binary = candidates.find(existsSync);
if (!binary) throw new Error(`whisper.cpp build succeeded but ${executableName} was not found under ${buildDir}`);
installBinary(binary);
console.log(`[local-asr] packaged ${binary} → ${target}`);

