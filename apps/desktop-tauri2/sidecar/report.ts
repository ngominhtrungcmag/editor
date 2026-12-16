/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFile } from "node:child_process";
import { arch, homedir, platform, release } from "node:os";
import { DapiError } from "@diffusionstudio/dapi";
import type { ToolArgs } from "@diffusionstudio/dapi";

const repo = "ngominhtrungcmag/editor";

export async function reportIssue({ title, body, commands, logs }: ToolArgs<"report">,
  version: string, signal: AbortSignal, run = execFile): Promise<{ url: string }> {
  title = title.trim();
  if (!title || /[\r\n\0]/.test(title) || Buffer.byteLength(title) > 256) {
    throw new DapiError("invalid-input", "Provide a one-line title up to 256 bytes.");
  }
  if (logs !== undefined && logs !== 0) {
    throw new DapiError("unsupported", "Tauri reports accept only explicitly supplied text. Set logs to 0.");
  }
  const issue = [
    body?.trim(),
    commands?.length ? `## Repro\n\n${commands.join("\n")}` : "",
    `## Environment\n\n| | |\n| --- | --- |\n| app | ${version} |\n| platform | ${platform()} ${release()} (${arch()}) |\n| desktop | Tauri 2 |`,
  ].filter(Boolean).join("\n\n");
  if (Buffer.byteLength(issue) > 16 * 1024 || issue.includes("\0")) {
    throw new DapiError("invalid-input", "The issue body must be text up to 16 KiB.");
  }
  return new Promise((resolve, reject) => {
    const gh = run("gh", ["issue", "create", "--repo", repo, "--title", title, "--body-file", "-"],
      { timeout: 20_000, maxBuffer: 4096, signal, killSignal: "SIGKILL",
        env: { HOME: homedir(), PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", GH_PROMPT_DISABLED: "1" } }, (error, stdout) => {
        if (error) {
          reject(new DapiError("unsupported", error.code === "ENOENT"
            ? "GitHub CLI (gh) is unavailable."
            : "GitHub CLI could not confirm issue creation. Check the repository before retrying."));
          return;
        }
        const url = stdout.trim().split("\n").pop() ?? "";
        if (!/^https:\/\/github\.com\/ngominhtrungcmag\/editor\/issues\/[1-9]\d{0,15}$/.test(url)) {
          reject(new Error("GitHub CLI did not return an issue URL. Check the repository before retrying."));
          return;
        }
        resolve({ url });
      });
    gh.stdin?.on("error", () => {}); // gh can reject before it reads stdin.
    gh.stdin?.end(issue + "\n");
  });
}
