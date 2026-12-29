/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Which launches are Squirrel housekeeping: only the four event flags, only
// on Windows, and only as the first argument, where Squirrel puts them. A
// deep link or `--hidden` in that position is a real launch.

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { quit: () => {} } }));

const { squirrelEvent, registerProjectType } = await import("./squirrel");

const exe = "C:\\Users\\me\\AppData\\Local\\DiffusionStudio\\app-1.0.0\\Diffusion Studio.exe";

describe("squirrelEvent", () => {
  it("registers the first installed handler for .orbital and removes only its own keys", () => {
    const reg = vi.fn((..._args: string[]) => "");
    const ext = "HKCU\\Software\\Classes\\.orbital";
    registerProjectType("stable", exe, false, reg);
    expect(reg).toHaveBeenCalledWith("add", ext, "/ve", "/d", "OrbitalStudio.Project", "/f");
    reg.mockReturnValue("    (Default)    REG_SZ    OrbitalStudio.Project\r\n");
    registerProjectType("stable", exe, true, reg);
    expect(reg).toHaveBeenCalledWith("delete", ext, "/ve", "/f");
    expect(reg).not.toHaveBeenCalledWith("delete", ext, "/f");
  });

  it("quotes file arguments and leaves the other channel's default alone", () => {
    const reg = vi.fn((..._args: string[]) => "    (Default)    REG_SZ    OrbitalStudio.Project\r\n");
    registerProjectType("beta", exe, false, reg);
    const calls = reg.mock.calls.map((call) => call.join(" "));
    expect(calls.some((c) => c.includes(`OrbitalStudioBeta.Project\\DefaultIcon`) && c.includes(`"${exe}",0`))).toBe(true);
    expect(calls.some((c) => c.includes(`OrbitalStudioBeta.Project\\shell\\open\\command`) && c.includes(`"${exe}" "%1"`))).toBe(true);
    expect(calls.some((c) => c.includes(".orbital\\OpenWithProgids /v OrbitalStudioBeta.Project"))).toBe(true);
    expect(calls.some((c) => c.includes(".orbital /ve") && c.startsWith("add"))).toBe(false);
    reg.mockClear();
    registerProjectType("beta", exe, true, reg);
    expect(reg.mock.calls.some((c) => c.join(" ").includes(".orbital /ve") && c[0] === "delete")).toBe(false);
  });
  it("recognises each event flag on Windows", () => {
    for (const flag of ["--squirrel-install", "--squirrel-updated", "--squirrel-uninstall", "--squirrel-obsolete"]) {
      expect(squirrelEvent([exe, flag, "1.0.0"], "win32")).toBe(flag);
    }
  });

  it("treats the first run and ordinary launches as launches", () => {
    expect(squirrelEvent([exe, "--squirrel-firstrun"], "win32")).toBeNull();
    expect(squirrelEvent([exe], "win32")).toBeNull();
    expect(squirrelEvent([exe, "--hidden"], "win32")).toBeNull();
    expect(squirrelEvent([exe, "diffusion://auth?x=1"], "win32")).toBeNull();
  });

  it("is never an event off Windows", () => {
    expect(squirrelEvent(["/Applications/Diffusion Studio.app/Contents/MacOS/Diffusion Studio", "--squirrel-install"], "darwin")).toBeNull();
  });
});
