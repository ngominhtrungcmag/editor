import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFountain, serializeFountain, SCREENPLAY_MODEL_VERSION, type ScriptBlock } from "../src/index";

const fixture = readFileSync(resolve(__dirname, "fixtures/three-scenes.fountain"), "utf8");

function blockContent(block: ScriptBlock): string {
  if (block.type === "character") return block.name;
  if (block.type === "unknown") return block.raw;
  return block.text;
}

function blockSignature(block: ScriptBlock): string {
  return `${block.type}:${blockContent(block)}`;
}

describe("Fountain screenplay contract", () => {
  it("parses a fixture with three scenes and all supported block types", () => {
    const result = parseFountain(fixture);
    expect(result.document.modelVersion).toBe(SCREENPLAY_MODEL_VERSION);
    expect(result.diagnostics).toEqual([]);
    expect(result.document.scenes).toHaveLength(3);
    expect(result.document.blocks.map((block) => block.type)).toEqual(expect.arrayContaining([
      "scene-heading", "action", "character", "dialogue", "parenthetical", "transition", "note",
    ]));
    expect(result.document.blocks.every((block) => block.sourceRange.start.line >= 1)).toBe(true);
    expect(result.document.blocks.every((block) => block.sourceRange.start.column >= 1)).toBe(true);
    expect(result.document.blocks.every((block) => block.sourceRange.end.line >= block.sourceRange.start.line)).toBe(true);
  });

  it("keeps block order and content through serialize and parse", () => {
    const first = parseFountain(fixture);
    const serialized = serializeFountain(first.document);
    const second = parseFountain(serialized);
    expect(second.diagnostics).toEqual([]);
    expect(second.document.blocks.map(blockSignature)).toEqual(first.document.blocks.map(blockSignature));
    expect(second.document.scenes.map((scene) => scene.heading.text)).toEqual([
      "INT. CONTROL ROOM - NIGHT", "EXT. ROOFTOP - DAWN", "INT. ARCHIVE - DAY",
    ]);
  });

  it("parses Fountain's explicit transition marker", () => {
    const result = parseFountain("INT. ROOM - DAY\n\n> CUT TO:");
    expect(result.diagnostics).toEqual([]);
    expect(result.document.blocks.map((block) => block.type)).toEqual(["scene-heading", "transition"]);
    expect(result.document.blocks[1]).toMatchObject({ type: "transition", text: "CUT TO:" });
  });

  it("is deterministic when parsing the same source twice", () => {
    const first = parseFountain(fixture);
    const second = parseFountain(fixture);
    expect(second).toEqual(first);
  });

  it("reports malformed notes and parentheticals with remediation", () => {
    const malformedNote = parseFountain("INT. ROOM - DAY\n\n[[unfinished note");
    expect(malformedNote.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "MALFORMED_NOTE", line: 3, column: 1, blockType: "note", remediation: expect.any(String) }),
    ]));

    const malformedParenthetical = parseFountain("INT. ROOM - DAY\n\n(whispers");
    expect(malformedParenthetical.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "MALFORMED_PARENTHETICAL", line: 3, column: 1, blockType: "parenthetical", remediation: expect.any(String) }),
    ]));
  });

  it("retains unknown syntax and emits a diagnostic before overwrite", () => {
    const source = "INT. ROOM - DAY\n\n~ centered text";
    const result = parseFountain(source);
    const unknown = result.document.blocks.find((block) => block.type === "unknown");
    expect(unknown).toBeDefined();
    expect(unknown?.raw).toContain("~ centered text");
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "UNKNOWN_SYNTAX", line: 3, blockType: "unknown", remediation: expect.any(String) }),
    ]));
    expect(serializeFountain(result.document)).toContain("~ centered text");
  });
});
