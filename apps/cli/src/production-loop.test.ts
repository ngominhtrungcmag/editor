/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PRODUCTION_LOOP_STAGES,
  collectProjectContext,
  evaluateLoopCompletion,
  runAgentProductionLoop,
  type ProductionStage,
} from "./production-loop";

describe("project context and agent production loop (S6-02)", () => {
  it("collects project context including entry source, assets.yml, FRAME.md, composition, and revision", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-ctx-"));
    try {
      writeFileSync(join(dir, "index.tsx"), "export default function Scene() { return null; }\n", "utf8");
      writeFileSync(join(dir, "assets.yml"), "version: 1\nassets: []\n", "utf8");
      writeFileSync(join(dir, "FRAME.md"), "# Brand Frame\nAccent: #6E56CF\n", "utf8");
      writeFileSync(join(dir, "composition.json"), JSON.stringify({ id: "Hero", fps: 30 }), "utf8");
      mkdirSync(join(dir, ".orbital"));
      writeFileSync(join(dir, ".orbital", "history.json"), JSON.stringify([{ id: "r1" }, { id: "r2" }]), "utf8");

      const ctx = await collectProjectContext(dir);
      expect(ctx).toEqual({
        version: 1,
        projectDir: expect.stringContaining(dir.split("/").pop()!),
        entryFile: "index.tsx",
        source: "export default function Scene() { return null; }\n",
        composition: { id: "Hero", fps: 30 },
        assets: "version: 1\nassets: []\n",
        frameMd: "# Brand Frame\nAccent: #6E56CF\n",
        revision: 2,
      });

      // Fallback to docs/brand/FRAME.md when root FRAME.md is absent
      rmSync(join(dir, "FRAME.md"));
      mkdirSync(join(dir, "docs", "brand"), { recursive: true });
      writeFileSync(join(dir, "docs", "brand", "FRAME.md"), "# Nested Brand Frame\n", "utf8");
      const fallbackCtx = await collectProjectContext(dir, { revision: 7 });
      expect(fallbackCtx.frameMd).toBe("# Nested Brand Frame\n");
      expect(fallbackCtx.revision).toBe(7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never marks compile/check pass alone as succeeded and enforces capture/inspect/render + outputs", () => {
    const checkOnly = evaluateLoopCompletion({
      completedStages: ["context", "plan", "edit", "check"],
      changedFiles: ["index.tsx"],
      outputs: [],
      revision: 3,
    });
    expect(checkOnly.status).toBe("incomplete");
    expect(checkOnly.unresolvedErrors.some((e) => e.includes("capture"))).toBe(true);
    expect(checkOnly.unresolvedErrors.some((e) => e.includes("inspect"))).toBe(true);
    expect(checkOnly.unresolvedErrors.some((e) => e.includes("render"))).toBe(true);
    expect(checkOnly.unresolvedErrors.some((e) => e.includes("outputs"))).toBe(true);

    const previewOnlyOk = evaluateLoopCompletion({
      completedStages: ["context", "plan", "edit", "check", "capture", "inspect"],
      changedFiles: ["index.tsx"],
      outputs: [{ kind: "capture", path: "/tmp/0f.png", frameHash: "abc123" }],
      warnings: ["Font fallback used"],
      revision: 4,
      requireRender: false,
    });
    expect(previewOnlyOk.status).toBe("succeeded");
    expect(previewOnlyOk.warnings).toEqual(["Font fallback used"]);
    expect(previewOnlyOk.unresolvedErrors).toEqual([]);

    const failedEvenIfAllStages = evaluateLoopCompletion({
      completedStages: [...PRODUCTION_LOOP_STAGES],
      changedFiles: ["index.tsx"],
      outputs: [{ kind: "render", path: "/tmp/out.mp4" }],
      unresolvedErrors: ["Visual mismatch at frame 30"],
      revision: 5,
    });
    expect(failedEvenIfAllStages.status).toBe("failed");
    expect(failedEvenIfAllStages.unresolvedErrors).toEqual(["Visual mismatch at frame 30"]);
  });

  it("runs stages in strict order and stops early with failed status if check fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbital-loop-"));
    try {
      writeFileSync(join(dir, "index.tsx"), "export const Scene = () => null;", "utf8");
      const trace: ProductionStage[] = [];

      const okRun = await runAgentProductionLoop(dir, {
        plan: () => { trace.push("plan"); },
        edit: () => {
          trace.push("edit");
          return { changedFiles: ["index.tsx"], warnings: ["Adjusted spacing"], revision: 1 };
        },
        check: () => {
          trace.push("check");
          return { ok: true };
        },
        capture: () => {
          trace.push("capture");
          return { outputs: [{ kind: "capture", path: "/tmp/frame-0.png", frameHash: "sha256:0" }] };
        },
        inspect: () => {
          trace.push("inspect");
          return { ok: true };
        },
        render: () => {
          trace.push("render");
          return {
            outputs: [
              { kind: "render", path: "/tmp/out.mp4" },
              { kind: "manifest", path: "/tmp/manifest.json" },
            ],
          };
        },
      });

      expect(trace).toEqual(["plan", "edit", "check", "capture", "inspect", "render"]);
      expect(okRun.summary).toEqual({
        version: 1,
        status: "succeeded",
        completedStages: [...PRODUCTION_LOOP_STAGES],
        changedFiles: ["index.tsx"],
        outputs: [
          { kind: "capture", path: "/tmp/frame-0.png", frameHash: "sha256:0" },
          { kind: "render", path: "/tmp/out.mp4" },
          { kind: "manifest", path: "/tmp/manifest.json" },
        ],
        warnings: ["Adjusted spacing"],
        unresolvedErrors: [],
        revision: 1,
      });

      // Early stop when check fails
      const failTrace: ProductionStage[] = [];
      const failedRun = await runAgentProductionLoop(dir, {
        plan: () => { failTrace.push("plan"); },
        edit: () => {
          failTrace.push("edit");
          return { changedFiles: ["index.tsx"] };
        },
        check: () => {
          failTrace.push("check");
          return { ok: false, errors: ["Missing asset bg.png"] };
        },
        capture: () => {
          failTrace.push("capture");
          return { outputs: [] };
        },
        inspect: () => {
          failTrace.push("inspect");
          return { ok: true };
        },
      });

      expect(failTrace).toEqual(["plan", "edit", "check"]);
      expect(failedRun.summary.status).toBe("failed");
      expect(failedRun.summary.unresolvedErrors).toContain("Missing asset bg.png");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
