/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sessionUrl } from "./byok-client";
import { createCliProgram } from "./index";

afterEach(() => vi.unstubAllEnvs());

const params = () => Object.fromEntries(sessionUrl("http://127.0.0.1:3274/mcp").searchParams);

it("names the working directory, or the project the user chose", async () => {
  vi.stubEnv("ORBITAL_PROJECT", "");
  expect(params()).toEqual({ cwd: process.cwd() });

  let during: unknown;
  const call = vi.fn(async () => ((during = params()), {}));
  await createCliProgram({ call: call as never, stdout: () => {}, setExitCode: () => {} })
    .parseAsync(["context", "--project", "films/a"], { from: "user" });
  expect(call).toHaveBeenCalled();
  expect(during).toEqual({ project: resolve("films/a") });
});
