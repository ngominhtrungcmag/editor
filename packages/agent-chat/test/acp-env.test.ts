/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hydrateAcpEnv } from "../src/host/env";

const { execFile, existsSync, userInfo } = vi.hoisted(() => ({
  execFile: vi.fn(),
  existsSync: vi.fn(),
  userInfo: vi.fn(),
}));

vi.mock("node:child_process", () => ({ execFile, spawn: vi.fn() }));
vi.mock("node:fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:fs")>(),
  existsSync,
}));
vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  userInfo,
}));

const systemPath = "/usr/bin:/bin:/usr/sbin:/sbin";

describe.skipIf(process.platform === "win32")("hydrateAcpEnv", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    existsSync.mockReturnValue(true);
    userInfo.mockReturnValue({ homedir: "/Users/acp", shell: "/bin/bash" });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("starts a trusted shell with a bounded probe and uses only absolute PATH entries", async () => {
    vi.stubEnv("SHELL", "/project/bin/shell");
    vi.stubEnv("HOME", "/project/home");
    vi.stubEnv("PATH", "/project/bin");
    vi.stubEnv("ACP_TEST_SECRET", "mock-secret");
    execFile.mockImplementation((_shell, _args, _options, callback) => {
      callback(null, "startup output\n__S__ /relative::/opt/custom/bin:bin:/opt/custom/bin:/Users/acp/My Tools/bin:__E__");
      return new EventEmitter();
    });

    await expect(hydrateAcpEnv()).resolves.toEqual({
      env: { HOME: "/Users/acp", PATH: "/opt/custom/bin:/Users/acp/My Tools/bin" },
      extraDirs: [],
    });
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/bin/bash",
      ["-ilc", "command printf '__S__%s__E__' \"$PATH\""],
      {
        cwd: "/",
        env: { HOME: "/Users/acp", PATH: systemPath },
        timeout: 5000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024,
        encoding: "utf8",
        windowsHide: true,
      },
      expect.any(Function),
    );
  });

  it.each([
    { error: new Error("probe timed out"), stdout: "__S__/partial/bin__E__" },
    { error: null, stdout: "__S__:/relative/../bin\0:./relative:bin:__E__" },
    { error: null, stdout: "startup output only" },
  ])("falls back to the system PATH when the probe cannot supply it", async ({ error, stdout }) => {
    userInfo.mockReturnValue({ homedir: "relative-home", shell: "/project/bin/shell" });
    execFile.mockImplementation((_shell, _args, _options, callback) => {
      callback(error, stdout);
      return new EventEmitter();
    });

    await expect(hydrateAcpEnv()).resolves.toEqual({
      env: { HOME: "/", PATH: systemPath },
      extraDirs: [],
    });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls[0]?.[0]).toBe("/bin/zsh");
  });

  it("uses the system PATH when no trusted system shell is available", async () => {
    existsSync.mockReturnValue(false);
    userInfo.mockImplementation(() => { throw new Error("no account entry"); });

    await expect(hydrateAcpEnv()).resolves.toEqual({
      env: { HOME: "/", PATH: systemPath },
      extraDirs: [],
    });
    expect(execFile).not.toHaveBeenCalled();
  });
});
