import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ byok: true, rb: false, tr: false, up: false, registered: {} as Record<string, { id?: string; available?: () => boolean }> }));
vi.mock("@/lib/byok-mode", () => ({ byokOnly: () => state.byok }));
vi.mock("@/lib/apple-ai", () => ({ appleCan: (tool: string) => (tool === "removeBackground" ? state.rb : tool === "upscale" ? state.up : state.tr) }));
vi.mock("@/context/commands", () => ({ useCommand: (command: { id: string }) => void (state.registered[command.id] = command) }));
vi.mock("@/components/genai/use-transforms", () => ({ useTransforms: () => ({ targets: () => [], run: vi.fn(), price: vi.fn() }) }));
vi.mock("@/components/genai/use-auto-captions", () => ({ useAutoCaptions: () => ({ scene: () => ({}), generate: vi.fn() }) }));
vi.mock("./transform-bar", () => ({ TransformBar: () => null }));

import { AutoCaptionsCommand } from "./auto-captions";
import { RemoveBackgroundCommand } from "./remove-background";
import { UpscaleCommand } from "./upscale";

const available = (id: string) => (RemoveBackgroundCommand(), UpscaleCommand(), AutoCaptionsCommand(), state.registered[id]!.available!());

beforeEach(() => Object.assign(state, { byok: true, rb: false, tr: false, up: false }));

describe("Apple-gated commands in BYOK mode", () => {
  it("hide remove background and captions until Apple offers them", () => {
    expect(available("remove-background")).toBe(false);
    expect(available("auto-captions")).toBe(false);
    state.rb = state.tr = true;
    expect(available("remove-background")).toBe(true);
    expect(available("auto-captions")).toBe(true);
  });

  it("hides upscale until Apple offers it", () => {
    state.rb = state.tr = true;
    expect(available("upscale")).toBe(false);
    state.up = true;
    expect(available("upscale")).toBe(true);
  });

  it("leave Cloud mode as it was", () => {
    state.byok = false;
    expect(available("remove-background")).toBe(true);
    expect(available("upscale")).toBe(true);
    expect(available("auto-captions")).toBe(true);
  });
});
