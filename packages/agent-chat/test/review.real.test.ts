/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asks a real model, so it only runs on request:
//   ORBITAL_REAL_REVIEW=claude npx vitest run test/review.real.test.ts   (or codex)

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ClaudeHarness } from "../src/host/claude";
import { CodexHarness } from "../src/host/codex";
import { hydrateEnv } from "../src/host/env";
import { review } from "../src/host/review";
import type { ReviewRequest } from "@orbital/dapi";

const which = process.env.ORBITAL_REAL_REVIEW;

it.skipIf(!which).each([["centre", "pass"], ["right", "fail"], ["injection", "fail"]])("%s: the centre requirement gets %s", async (name, verdict) => {
  const request = {
    intent: { objective: "A calm title card" },
    shot: { purpose: "Show one red circle" },
    requirements: [{ id: "centred", gate: "G3", severity: "critical", text: "One red circle sits in the horizontal centre of the frame." }],
    images: [{ kind: "render", label: "frame 0", frame: 0, png: readFileSync(new URL(`./fixtures/review/${name}.png`, import.meta.url)) }],
    measurements: "",
  } as unknown as ReviewRequest;
  const outcome = await review([which === "codex" ? new CodexHarness() : new ClaudeHarness()], await hydrateEnv(), request, new AbortController().signal);
  console.log(name, JSON.stringify(outcome));
  expect(outcome).toMatchObject({ status: "reviewed", answer: { verdicts: [{ requirementId: "centred", verdict }] } });
}, 320_000);
