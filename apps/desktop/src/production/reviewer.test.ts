/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { ReviewRequest } from "@orbital/dapi";
import { createReviewer } from "./reviewer";

const review = vi.hoisted(() => vi.fn());
vi.mock("../agent-chat", () => ({ agentChatReview: review }));

it("passes the setting and request to the isolated host", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-test-"));
  try {
    mkdirSync(join(dir, "production"));
    writeFileSync(join(dir, "production", "reviewer.json"), JSON.stringify({ harness: "claude", model: "sonnet", effort: "high" }));
    review.mockResolvedValue({ status: "failed", reason: "no-vision", message: "no" });
    const request = {} as ReviewRequest;
    expect(await createReviewer(dir).review(request, new AbortController().signal)).toMatchObject({ reason: "no-vision" });
    expect(review).toHaveBeenCalledWith(request, { harness: "claude", model: "sonnet", effort: "high" }, expect.any(AbortSignal));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
