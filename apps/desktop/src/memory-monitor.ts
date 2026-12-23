/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { app } from "electron";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { freemem, totalmem } from "node:os";

const SAMPLE_INTERVAL_MS = 30_000;

/** Past this the log becomes `.1`, replacing the last one: about two days are kept. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

type MemoryContext = {
  windowVisible: boolean;
  rendererPid: number | null;
};

export type MemoryMonitor = {
  sample(reason: string): void;
  stop(): void;
};

function bytes(value: number): number {
  return Math.max(0, Math.round(value));
}

/**
 * Persists process and system memory samples so a later investigation can
 * distinguish a main-process leak from renderer or system pressure.
 */
export function startMemoryMonitor(context: () => MemoryContext): MemoryMonitor {
  const directory = join(app.getPath("userData"), "diagnostics");
  const file = join(directory, "memory-usage.jsonl");
  let stopped = false;
  let writing = Promise.resolve();

  const sample = (reason: string) => {
    if (stopped) return;
    writing = writing.then(async () => {
      const main = process.memoryUsage();
      const metrics = app.getAppMetrics().map((metric) => ({
        pid: metric.pid,
        type: metric.type,
        cpuPercent: metric.cpu.percentCPUUsage,
        workingSetSize: bytes(metric.memory.workingSetSize * 1024),
        peakWorkingSetSize: bytes(metric.memory.peakWorkingSetSize * 1024),
        privateBytes: bytes((metric.memory.privateBytes ?? 0) * 1024),
      }));
      const record = {
        ts: new Date().toISOString(),
        reason,
        pid: process.pid,
        appVersion: app.getVersion(),
        context: context(),
        main: {
          rss: bytes(main.rss),
          heapTotal: bytes(main.heapTotal),
          heapUsed: bytes(main.heapUsed),
          external: bytes(main.external),
          arrayBuffers: bytes(main.arrayBuffers),
        },
        system: {
          total: bytes(totalmem()),
          free: bytes(freemem()),
          used: bytes(totalmem() - freemem()),
        },
        processes: metrics,
      };
      await mkdir(directory, { recursive: true });
      const size = await stat(file).then((info) => info.size, () => 0);
      if (size > MAX_LOG_BYTES) await rename(file, `${file}.1`);
      await appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
    }).catch(() => {
      // Diagnostics must never interfere with the editor if the disk is full
      // or the user data directory is temporarily unavailable.
    });
  };

  const timer = setInterval(() => sample("interval"), SAMPLE_INTERVAL_MS);
  timer.unref();
  sample("startup");

  return {
    sample,
    stop() {
      if (stopped) return;
      clearInterval(timer);
      sample("shutdown");
      stopped = true;
    },
  };
}
