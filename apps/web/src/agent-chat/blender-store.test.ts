import { describe, expect, it, vi } from "vitest";

import type { BlenderFilm, BlenderVersion } from "@desktop-host/main-channels";

vi.mock("@/init", async () => {
  const { Store } = await vi.importActual<typeof import("@/lib/store")>("@/lib/store");
  const items = new Map<string, string>();
  return { store: new Store("test", { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) } as Storage) };
});
vi.mock("@/lib/ipc", () => ({ mainBridge: { call: vi.fn() } }));

const { changePrompt, newShotPrompt, shownVersion, sizeLabel, statusOf, timeLeft, typedPrompt } = await import("./blender-store");

const none: BlenderVersion = { path: null, updatedAt: 0, stale: false, done: 0, total: 100 };
const made = (updatedAt: number, stale = false): BlenderVersion => ({ path: "/film.mov", updatedAt, stale, done: 100, total: 100 });
const film = (versions: Partial<BlenderFilm["versions"]>, rest: Partial<BlenderFilm> = {}): BlenderFilm => ({
  dir: "/p/blender/silk", name: "silk", found: true, shots: 6, seconds: 14, size: "1920x1080", updatedAt: 0, added: false, job: null, error: null,
  versions: { glance: none, small: none, full: none, ...versions }, ...rest,
});

describe("Blender tab", () => {
  it("shows the best version that matches the scenes, else the newest", () => {
    expect(shownVersion(film({}))).toBeNull();
    expect(shownVersion(film({ glance: made(3), full: made(1) }))).toBe("full");
    expect(shownVersion(film({ glance: made(3), full: made(1, true) }))).toBe("glance");
    expect(shownVersion(film({ glance: made(3, true), full: made(1, true) }))).toBe("glance");
  });

  it("allows inspecting an older preview and falls back when its file disappears", () => {
    const versions = { glance: made(1, true), full: made(2) };
    expect(shownVersion(film(versions), "glance")).toBe("glance");
    expect(shownVersion(film(versions), "small")).toBe("full");
    expect(shownVersion(film({}), "glance")).toBeNull();
  });

  it("names a film's state, the render first", () => {
    expect(statusOf(film({})).text).toBe("Not rendered");
    expect(statusOf(film({ glance: made(1) })).text).toBe("Preview ready");
    expect(statusOf(film({ full: made(1) }, { added: true })).text).toBe("Final imported");
    expect(statusOf(film({ full: { ...none, done: 42 } }, { job: { quality: "full", secondsLeft: null } })).text).toBe("Rendering 42%");
    expect(statusOf(film({}, { queue: { quality: "full", state: "queued", position: 2 } })).text).toBe("Queued · #2");
    expect(statusOf(film({}, { queue: { quality: "full", state: "paused", position: null }, job: { quality: "full", secondsLeft: null } })).text).toBe("Paused");
  });

  it("scales sizes to the long edge and words the time left", () => {
    expect(sizeLabel("1920x1080", 480)).toBe("480 × 270");
    expect(sizeLabel("1080x1920", 640)).toBe("360 × 640");
    expect(timeLeft(4320)).toBe("1 h 12 min left");
  });

  it("shows a prompt back as it was typed", () => {
    const typed = "Red silk falls\n\nThen a ball rolls in";
    expect(typedPrompt(newShotPrompt(typed, "/p/blender/silk", "/skill"))).toBe(typed);
    expect(typedPrompt(changePrompt(typed, "/p/blender/silk", "/skill"))).toBe(typed);
  });
});
