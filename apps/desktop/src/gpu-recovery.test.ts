import { describe, expect, it } from "vitest";

import { gpuFallbackArgs, isUnexpectedChildProcessExit } from "./gpu-recovery";

describe("GPU startup recovery", () => {
  it("adds a one-time software-rendered retry without duplicating flags", () => {
    expect(gpuFallbackArgs(["--hidden", "--foo=bar"])).toEqual([
      "--hidden",
      "--foo=bar",
      "--disable-gpu",
      "--gpu-fallback",
    ]);
    expect(gpuFallbackArgs(["--disable-gpu"])).toBeNull();
    expect(gpuFallbackArgs(["--gpu-fallback"])).toBeNull();
  });

  it("only recovers from an unexpected child-process exit", () => {
    expect(isUnexpectedChildProcessExit("abnormal-exit")).toBe(true);
    expect(isUnexpectedChildProcessExit("clean-exit")).toBe(false);
    expect(isUnexpectedChildProcessExit("launch-failed")).toBe(true);
  });
});
