/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { IpcMainEvent, WebContents } from "electron";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuthTokenVault } from "../credentials/oauth-vault";
import { MAIN_CHANNELS } from "../main-channels";
import { registerSyncAndAuthIpc } from "./ipc";
import { createOfflineSyncQueue } from "./offline-queue";
import { sanitizeSettingsForSync } from "./payload";

const {
  OAUTH_STATUS,
  OAUTH_CLEAR,
  SYNC_QUEUE_SNAPSHOT,
  SYNC_QUEUE_RESOLVE_CONFLICT,
  SYNC_ENQUEUE_PROJECT,
} = MAIN_CHANNELS;

const appUrl = "file:///Applications/Orbital%20Studio.app/web/index.html";
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value: string) => {
      const buf = Buffer.from(value, "utf8");
      for (let i = 0; i < buf.length; i++) buf[i] = buf[i]! ^ 0x5a;
      return buf;
    },
    decryptString: (value: Buffer) => {
      const copy = Buffer.from(value);
      for (let i = 0; i < copy.length; i++) copy[i] = copy[i]! ^ 0x5a;
      return copy.toString("utf8");
    },
  };
}

async function setup(options?: { online?: boolean; conflict?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), "orbital-sync-ipc-"));
  dirs.push(dir);
  const oauthVault = new OAuthTokenVault(join(dir, "oauth-session.json"), fakeSafeStorage(), "linux");

  let online = options?.online ?? false;
  const transport = vi.fn(async () =>
    options?.conflict
      ? {
          ok: false as const,
          kind: "conflict" as const,
          remoteRevision: 4,
          conflictingPaths: ["index.tsx"],
          message: "Remote ahead",
        }
      : { ok: true as const },
  );

  const syncQueue = createOfflineSyncQueue({
    isOnline: () => online,
    transport,
  });

  const mainFrame = { url: `${appUrl}#/settings` };
  const contents = { mainFrame };
  const handlers = new Map<string, (payload: unknown, event: IpcMainEvent) => unknown>();

  registerSyncAndAuthIpc(
    {
      handle: (channel, handler) => {
        handlers.set(channel, handler as never);
      },
    },
    {
      oauthVault,
      syncQueue,
      getContents: () => contents as WebContents,
      appUrl,
    },
  );

  return {
    oauthVault,
    syncQueue,
    mainFrame,
    setOnline: (value: boolean) => {
      online = value;
    },
    call(channel: string, payload: unknown, frame: unknown = mainFrame, sender: unknown = contents) {
      return handlers.get(channel)!(payload, { sender, senderFrame: frame } as IpcMainEvent);
    },
  };
}

describe("registerSyncAndAuthIpc", () => {
  it("returns redacted OAuth status without token leakage and clears session via OAUTH_CLEAR", async () => {
    const { call, oauthVault } = await setup();

    const accessToken = "secret_oauth_access_token_123";
    const refreshToken = "secret_oauth_refresh_token_456";

    await oauthVault.saveToken({
      accessToken,
      refreshToken,
      expiresAt: 1_900_000_000,
      scope: "sync:read",
      accountId: "acct_1",
      email: "user@orbital.local",
    });

    const status = await call(OAUTH_STATUS, undefined);
    expect(status).toEqual({
      authenticated: true,
      storageAvailable: true,
      hasRefreshToken: true,
      expiresAt: 1_900_000_000,
      scope: "sync:read",
      accountId: "acct_1",
      email: "user@orbital.local",
    });
    expect(JSON.stringify(status)).not.toContain(accessToken);
    expect(JSON.stringify(status)).not.toContain(refreshToken);

    const cleared = await call(OAUTH_CLEAR, undefined);
    expect(cleared).toEqual({
      authenticated: false,
      storageAvailable: true,
      hasRefreshToken: false,
    });
    expect(await oauthVault.getToken()).toBeNull();
  });

  it("returns non-blocking offline queue snapshot even when offline and signed out", async () => {
    const { call, syncQueue } = await setup({ online: false });

    syncQueue.enqueue(sanitizeSettingsForSync({ theme: "dark" }, 1));
    const snapshot = call(SYNC_QUEUE_SNAPSHOT, undefined);

    expect(snapshot).toMatchObject({
      online: false,
      pendingCount: 1,
      conflicts: [],
    });
    expect((snapshot as { items: unknown[] }).items).toHaveLength(1);
  });

  it("validates conflict resolution payloads strictly and resolves conflicts", async () => {
    const { call, syncQueue } = await setup({ online: true, conflict: true });

    const item = syncQueue.enqueue(sanitizeSettingsForSync({ fps: 60 }, 2));
    await syncQueue.flush();

    const invalidPayloads = [
      null,
      undefined,
      [],
      {},
      { entryId: item.id },
      { entryId: "", resolution: "keep-local" },
      { entryId: "   ", resolution: "keep-local" },
      { entryId: 123, resolution: "keep-local" },
      { entryId: item.id, resolution: "manual" },
      { entryId: item.id, resolution: "overwrite" },
      { entryId: item.id, resolution: "keep-local", extra: true },
    ];

    for (const payload of invalidPayloads) {
      expect(() => call(SYNC_QUEUE_RESOLVE_CONFLICT, payload)).toThrow(
        "Invalid sync conflict resolution request",
      );
    }

    await expect(async () => call(OAUTH_STATUS, {})).rejects.toThrow("Invalid OAuth status request");
    await expect(async () => call(OAUTH_CLEAR, {})).rejects.toThrow("Invalid OAuth clear request");
    expect(() => call(SYNC_QUEUE_SNAPSHOT, {})).toThrow("Invalid sync queue snapshot request");

    const resolved = call(SYNC_QUEUE_RESOLVE_CONFLICT, {
      entryId: item.id,
      resolution: "fork-copy",
    });
    expect(resolved).toMatchObject({
      id: item.id,
      status: "queued",
      resolvedPolicy: "fork-copy",
    });
  });

  it("enqueues a sanitized project sync payload with local-only media and returns entry + snapshot", async () => {
    const { call, syncQueue } = await setup();
    const res = call(SYNC_ENQUEUE_PROJECT, {
      projectId: "proj-1",
      displayName: "Hero Video",
      baseRevision: 4,
      files: [
        { relativePath: "assets/b-roll.mp4", sizeBytes: 12_000_000 },
        { relativePath: "index.tsx", content: "export default () => null;\n", sizeBytes: 27 },
      ],
      settings: {
        theme: "dark",
        fps: 30,
      },
    }) as {
      entry: {
        id: string;
        kind: string;
        projectId: string;
        status: string;
        payload: {
          projectId: string;
          revision: number;
          baseRevision: number;
          files: Array<{ relativePath: string; sha256: string }>;
          localMedia: Array<{ relativePath: string; storage: string; reason: string }>;
          metadata: { settings?: Record<string, unknown> };
        };
      };
      snapshot: { pendingCount: number; items: unknown[] };
    };

    expect(res.entry.kind).toBe("project");
    expect(res.entry.projectId).toBe("proj-1");
    expect(res.entry.status).toBe("queued");
    expect(res.entry.payload.revision).toBe(5);
    expect(res.entry.payload.baseRevision).toBe(4);
    expect(res.entry.payload.files.map((f) => f.relativePath)).toEqual(["index.tsx"]);
    expect(res.entry.payload.localMedia).toEqual([
      {
        relativePath: "assets/b-roll.mp4",
        sizeBytes: 12_000_000,
        storage: "local-only",
        reason: "large-media-v1",
      },
    ]);
    expect(res.entry.payload.metadata).toEqual({
      settings: { theme: "dark", fps: 30 },
    });
    expect(res.snapshot.pendingCount).toBe(1);
    expect(syncQueue.getSnapshot().items).toHaveLength(1);
  });

  it("strips credential keys from settings and rejects embedded tokens in settings or files without enqueueing", async () => {
    const { call, syncQueue } = await setup({ online: false });

    const stripped = call(SYNC_ENQUEUE_PROJECT, {
      projectId: "proj-2",
      baseRevision: 0,
      files: [{ relativePath: "index.tsx", content: "export const x = 1;\n", sizeBytes: 19 }],
      settings: {
        theme: "light",
        apiKey: "should-be-stripped",
        auth: { accessToken: "strip-me", provider: "google" },
      },
    }) as { entry: { payload: { metadata: Record<string, unknown> } } };

    expect(stripped.entry.payload.metadata).toEqual({
      settings: { theme: "light", auth: { provider: "google" } },
    });
    expect(JSON.stringify(syncQueue.getSnapshot())).not.toContain("should-be-stripped");
    expect(JSON.stringify(syncQueue.getSnapshot())).not.toContain("strip-me");

    expect(() =>
      call(SYNC_ENQUEUE_PROJECT, {
        projectId: "proj-3",
        baseRevision: 0,
        files: [{ relativePath: "index.tsx", content: "export const x = 1;\n", sizeBytes: 19 }],
        settings: { note: "Bearer leaked-jwt-token" },
      }),
    ).toThrow(/forbidden credential/i);

    expect(() =>
      call(SYNC_ENQUEUE_PROJECT, {
        projectId: "proj-4",
        baseRevision: 0,
        files: [
          {
            relativePath: "index.tsx",
            content: 'const key = "sk-1234567890abcdef";\n',
            sizeBytes: 34,
          },
        ],
      }),
    ).toThrow(/forbidden credential/i);

    expect(syncQueue.getSnapshot().items).toHaveLength(1);

    for (const badPayload of [
      null,
      {},
      { projectId: "", baseRevision: 0, files: [] },
      { projectId: "proj-5", baseRevision: -1, files: [] },
      { projectId: "proj-5", baseRevision: 2, revision: 1, files: [] },
      { projectId: "proj-5", baseRevision: 0, files: "not-array" },
      { projectId: "proj-5", baseRevision: 0, files: [{ relativePath: "", sizeBytes: 1 }] },
      { projectId: "proj-5", baseRevision: 0, files: [{ relativePath: "../outside.tsx", sizeBytes: 1 }] },
      { projectId: "proj-5", baseRevision: 0, files: [{ relativePath: "/absolute.tsx", sizeBytes: 1 }] },
      { projectId: "proj-5", baseRevision: 0, files: [{ relativePath: "C:\\outside.tsx", sizeBytes: 1 }] },
      { projectId: "proj-5", baseRevision: 0, files: [{ relativePath: "assets//file.png", sizeBytes: 1 }] },
      { projectId: "proj-5", baseRevision: 0, files: [{ relativePath: "./index.tsx", sizeBytes: 1 }] },
      { projectId: "proj-5", baseRevision: 0, files: [], settings: [] },
      { projectId: "proj-5", baseRevision: 0, files: [], extra: true },
    ]) {
      expect(() => call(SYNC_ENQUEUE_PROJECT, badPayload)).toThrow(
        "Invalid sync project enqueue request",
      );
    }
  });

  it("rejects detached frames, iframes, other windows, and navigated frames on every handler", async () => {
    const { call, mainFrame } = await setup();

    const calls: Array<[string, unknown]> = [
      [OAUTH_STATUS, undefined],
      [OAUTH_CLEAR, undefined],
      [SYNC_QUEUE_SNAPSHOT, undefined],
      [SYNC_QUEUE_RESOLVE_CONFLICT, { entryId: "sync-1", resolution: "keep-local" }],
      [
        SYNC_ENQUEUE_PROJECT,
        {
          projectId: "proj-1",
          baseRevision: 0,
          files: [{ relativePath: "index.tsx", content: "export {};\n", sizeBytes: 11 }],
        },
      ],
    ];

    for (const [channel, payload] of calls) {
      await expect(async () => call(channel, payload, null)).rejects.toThrow(
        "Untrusted sync/auth request",
      );
      await expect(async () => call(channel, payload, { ...mainFrame })).rejects.toThrow(
        "Untrusted sync/auth request",
      );
      await expect(async () => call(channel, payload, mainFrame, { mainFrame })).rejects.toThrow(
        "Untrusted sync/auth request",
      );
    }

    mainFrame.url = "https://evil.example.com/index.html";
    for (const [channel, payload] of calls) {
      await expect(async () => call(channel, payload)).rejects.toThrow(
        "Untrusted sync/auth request",
      );
    }
  });
});
