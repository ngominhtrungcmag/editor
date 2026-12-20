import { describe, expect, it } from "vitest";
import { CHANGELOG_ENTRIES, formatChangelog } from "./changelog";

describe("application changelog", () => {
  it("contains the shipped feature groups", () => {
    const text = formatChangelog();
    expect(CHANGELOG_ENTRIES.length).toBeGreaterThanOrEqual(4);
    expect(text).toContain("Deterministic composition rendering");
    expect(text).toContain("Orbital agent tools");
    expect(text).toContain("Electron packaging reliability");
    expect(text).toContain("•");
  });

  it("formats custom entries for the menu dialog", () => {
    expect(formatChangelog([{ title: "Test", details: ["One", "Two"] }])).toBe(
      "Test\n• One\n• Two",
    );
  });
});
