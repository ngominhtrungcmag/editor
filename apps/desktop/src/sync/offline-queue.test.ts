/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from "vitest";
import { createOfflineSyncQueue } from "./offline-queue";
import { buildProjectSyncPayload, sanitizeSettingsForSync } from "./payload";

describe("offline sync queue and conflict resolution (S9-03)", () => {
  it("enqueues changes offline without blocking local edits and flushes when online", async () => {
    let online = false;
    const transport = vi.fn(async () => ({ ok: true as const }));
    const queue = createOfflineSyncQueue({
      isOnline: () => online,
      transport,
    });

    const settingsPayload = sanitizeSettingsForSync({ theme: "dark" }, 1);
    const projectPayload = buildProjectSyncPayload({
      projectId: "proj-1",
      displayName: "Demo",
      revision: 2,
      files: [{ relativePath: "index.tsx", content: "export default () => null;", sizeBytes: 25 }],
    });

    const q1 = queue.enqueue(settingsPayload);
    const q2 = queue.enqueue(projectPayload);
    expect(q1.status).toBe("queued");
    expect(q2.status).toBe("queued");

    const offlineFlush = await queue.flush();
    expect(transport).not.toHaveBeenCalled();
    expect(offlineFlush.online).toBe(false);
    expect(offlineFlush.pendingCount).toBe(2);
    expect(offlineFlush.items.map((i) => i.status)).toEqual(["queued", "queued"]);

    online = true;
    const onlineFlush = await queue.flush();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(onlineFlush.pendingCount).toBe(0);
    expect(onlineFlush.items.map((i) => i.status)).toEqual(["synced", "synced"]);
  });

  it("retries transient errors up to maxRetries before marking failed", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, kind: "transient", message: "503 Unavailable" })
      .mockResolvedValueOnce({ ok: false, kind: "transient", message: "Timeout" })
      .mockResolvedValueOnce({ ok: false, kind: "transient", message: "Still down" });

    const queue = createOfflineSyncQueue({
      maxRetries: 3,
      isOnline: () => true,
      transport,
    });

    queue.enqueue(sanitizeSettingsForSync({ theme: "dark" }, 1));

    const s1 = await queue.flush();
    expect(s1.items[0]!.status).toBe("retry_scheduled");
    expect(s1.items[0]!.attempts).toBe(1);
    expect(s1.pendingCount).toBe(1);

    const s2 = await queue.flush();
    expect(s2.items[0]!.status).toBe("retry_scheduled");
    expect(s2.items[0]!.attempts).toBe(2);

    const s3 = await queue.flush();
    expect(s3.items[0]!.status).toBe("failed");
    expect(s3.items[0]!.attempts).toBe(3);
    expect(s3.items[0]!.lastError).toBe("Still down");
    expect(s3.pendingCount).toBe(0);
  });

  it("detects conflicts without auto-overwriting and resolves only via explicit policy", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        kind: "conflict",
        remoteRevision: 7,
        conflictingPaths: ["index.tsx"],
        message: "Remote is ahead at rev 7",
      })
      .mockResolvedValueOnce({ ok: true, syncedRevision: 8 });

    const queue = createOfflineSyncQueue({
      isOnline: () => true,
      transport,
    });

    const projectPayload = buildProjectSyncPayload({
      projectId: "proj-1",
      displayName: "Demo",
      revision: 6,
      baseRevision: 5,
      files: [{ relativePath: "index.tsx", content: "local-source", sizeBytes: 12 }],
    });

    const item = queue.enqueue(projectPayload);
    const conflictSnap = await queue.flush();
    expect(conflictSnap.conflicts).toHaveLength(1);
    expect(conflictSnap.conflicts[0]).toEqual({
      itemId: item.id,
      projectId: "proj-1",
      localRevision: 6,
      remoteRevision: 7,
      conflictingPaths: ["index.tsx"],
      policy: "manual",
      resolved: false,
    });
    expect(conflictSnap.items[0]!.status).toBe("conflict");
    expect((conflictSnap.items[0]!.payload as typeof projectPayload).files[0]!.content).toBe(
      "local-source",
    );

    // Reject implicit/manual policy
    expect(() => queue.resolveConflict(item.id, "manual" as never)).toThrow(/Invalid conflict/);

    // Explicit keep-local re-queues and succeeds on next flush
    const resolved = queue.resolveConflict(item.id, "keep-local");
    expect(resolved.status).toBe("queued");
    expect(resolved.resolvedPolicy).toBe("keep-local");
    expect(resolved.conflict?.resolved).toBe(true);

    const afterFlush = await queue.flush();
    expect(afterFlush.conflicts).toEqual([]);
    expect(afterFlush.items[0]!.status).toBe("synced");

    // Test keep-remote and fork-copy policies
    const t2 = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        kind: "conflict",
        remoteRevision: 10,
        conflictingPaths: ["FRAME.md"],
      })
      .mockResolvedValueOnce({
        ok: false,
        kind: "conflict",
        remoteRevision: 11,
        conflictingPaths: ["index.tsx"],
      });
    const q2 = createOfflineSyncQueue({ isOnline: () => true, transport: t2 });
    const a = q2.enqueue(sanitizeSettingsForSync({ fps: 30 }, 1));
    const b = q2.enqueue(sanitizeSettingsForSync({ fps: 60 }, 2));
    await q2.flush();

    expect(q2.resolveConflict(a.id, "keep-remote").status).toBe("synced");
    expect(q2.resolveConflict(b.id, "fork-copy")).toMatchObject({
      status: "queued",
      resolvedPolicy: "fork-copy",
    });
  });
});
