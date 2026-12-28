import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const requested = process.argv[2];
if (requested !== "stable" && requested !== "beta") {
  console.error("Usage: npm run package:<stable|beta>");
  process.exit(1);
}

const packageVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const betaVersion = packageVersion.includes("-") ? packageVersion : `${packageVersion}-beta.0`;
const stableVersion = process.env.ORBITAL_VERSION ?? packageVersion.replace(/-.+$/, "");
if (!/^\d+\.\d+\.\d+$/.test(stableVersion)) throw new Error(`Invalid package version: ${packageVersion}`);

const env = {
  ...process.env,
  ORBITAL_CHANNEL: requested,
  ORBITAL_VERSION: requested === "stable" ? stableVersion : betaVersion,
};
execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "package", "--workspace=@orbital/desktop"], {
  cwd: root,
  env,
  stdio: "inherit",
});
