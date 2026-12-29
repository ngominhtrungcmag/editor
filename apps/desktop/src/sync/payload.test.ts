/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import {
  SYNC_SCHEMA_VERSION,
  V1_MAX_SYNC_FILE_BYTES,
  assertNoCredentialsInPayload,
  buildProjectSyncPayload,
  isLocalOnlyMediaV1,
  sanitizeSettingsForSync,
} from "./payload";

describe("settings and project sync payloads (S9-02)", () => {
  it("rejects credential-like keys and token-like values in assertNoCredentialsInPayload", () => {
    for (const bad of [
      { apiKey: "abc" },
      { accessToken: "xyz" },
      { refreshToken: "xyz" },
      { nested: { secret: "s" } },
      { password: "p" },
      { authorization: "custom" },
      { cookie: "sid=1" },
      { privateKey: "pem" },
      { note: "Bearer my-jwt-token" },
      { note: "sk-1234567890abcdef" },
      { note: "ghp_1234567890abcdef" },
    ]) {
      expect(() => assertNoCredentialsInPayload(bad)).toThrow(/forbidden credential/i);
    }

    expect(() =>
      assertNoCredentialsInPayload({ theme: "dark", fps: 30, nested: { snap: true } }),
    ).not.toThrow();
  });

  it("strips credentials from settings while preserving safe preferences and rejecting embedded tokens", () => {
    const sanitized = sanitizeSettingsForSync(
      {
        theme: "dark",
        defaultFps: 30,
        apiKey: "should-be-stripped",
        auth: { accessToken: "strip-me", provider: "google" },
      },
      4,
      "2026-12-20T00:00:00.000Z",
    );

    expect(sanitized).toEqual({
      version: SYNC_SCHEMA_VERSION,
      revision: 4,
      updatedAt: "2026-12-20T00:00:00.000Z",
      settings: {
        theme: "dark",
        defaultFps: 30,
        auth: { provider: "google" },
      },
    });
    expect(JSON.stringify(sanitized)).not.toContain("should-be-stripped");
    expect(JSON.stringify(sanitized)).not.toContain("strip-me");

    expect(() =>
      sanitizeSettingsForSync({ note: "Bearer leaked-token" }, 1),
    ).toThrow(/forbidden credential/i);
    expect(() => sanitizeSettingsForSync({ theme: "dark" }, -1)).toThrow(/revision/i);
  });

  it("keeps media assets and oversized files local-only while syncing revisioned project source and metadata", () => {
    expect(isLocalOnlyMediaV1("assets/clip.mp4", 1024)).toBe(true);
    expect(isLocalOnlyMediaV1("assets/voice.wav", 512)).toBe(true);
    expect(isLocalOnlyMediaV1("models/scene.GLB", 512)).toBe(true);
    expect(isLocalOnlyMediaV1("assets/hero.png", 512)).toBe(true);
    expect(isLocalOnlyMediaV1("data/large.json", V1_MAX_SYNC_FILE_BYTES + 1)).toBe(true);
    expect(isLocalOnlyMediaV1("index.tsx", 2048)).toBe(false);
    expect(isLocalOnlyMediaV1("assets.yml", 512)).toBe(false);

    const payload = buildProjectSyncPayload({
      projectId: "proj-1",
      displayName: "Hero Video",
      revision: 5,
      baseRevision: 4,
      updatedAt: "2026-12-20T00:00:00.000Z",
      files: [
        { relativePath: "assets/b-roll.mp4", sizeBytes: 12_000_000 },
        { relativePath: "assets/poster.png", sizeBytes: 50_000 },
        { relativePath: "index.tsx", content: "export default () => null;\n", sizeBytes: 27 },
        { relativePath: "FRAME.md", content: "# Brand\n", sizeBytes: 8 },
      ],
      metadata: { fps: 30, width: 1920, height: 1080 },
    });

    expect(payload.version).toBe(SYNC_SCHEMA_VERSION);
    expect(payload.revision).toBe(5);
    expect(payload.baseRevision).toBe(4);
    expect(payload.files.map((f) => f.relativePath)).toEqual(["FRAME.md", "index.tsx"]);
    expect(payload.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.localMedia).toEqual([
      {
        relativePath: "assets/b-roll.mp4",
        sizeBytes: 12_000_000,
        storage: "local-only",
        reason: "large-media-v1",
      },
      {
        relativePath: "assets/poster.png",
        sizeBytes: 50_000,
        storage: "local-only",
        reason: "large-media-v1",
      },
    ]);

    expect(() =>
      buildProjectSyncPayload({
        projectId: "proj-1",
        displayName: "Hero Video",
        revision: 2,
        baseRevision: 5,
        files: [],
      }),
    ).toThrow(/baseRevision/i);

    expect(() =>
      buildProjectSyncPayload({
        projectId: "proj-1",
        displayName: "Hero Video",
        revision: 2,
        files: [],
        metadata: { apiKey: "secret-in-meta" },
      }),
    ).toThrow(/forbidden credential/i);
  });
});
