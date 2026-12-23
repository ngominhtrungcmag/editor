/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SKILLS_DIR = fileURLToPath(new URL("../../../docs/skills", import.meta.url));

const P0_SKILL_FILES = [
  "orbital.md",
  "orbital-compose.md",
  "orbital-check.md",
  "orbital-capture.md",
  "orbital-render.md",
  "orbital-animation.md",
] as const;

const REQUIRED_HEADINGS = [
  "## Trigger",
  "## Input",
  "## Tool Contract",
  "## Output Schema",
  "## Verification",
  "## Recovery",
  "## User Confirmation Required",
] as const;

describe("P0 Orbital agent skills (S6-03)", () => {
  it.each(P0_SKILL_FILES)(
    "%s exists with all 7 required contract headings, schemaVersion, and CLI exit codes",
    (fileName) => {
      const filePath = join(SKILLS_DIR, fileName);
      expect(existsSync(filePath)).toBe(true);

      const content = readFileSync(filePath, "utf8");
      for (const heading of REQUIRED_HEADINGS) {
        expect(content).toContain(heading);
      }

      expect(content).toContain("schemaVersion");
      for (const code of ["0", "2", "3", "4"]) {
        expect(content).toMatch(new RegExp(`\\b${code}\\b`));
      }
    },
  );
});
