/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { app } from "electron";
import { appendFile, mkdir, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MemoryPressure } from "./memory-pressure";
import type { MemoryStatus } from "./main-channels";

const SAMPLE_INTERVAL_MS = 30_000;

/** Past this the log becomes `.1`, replacing the last one: about two days are kept. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

type MemoryContext = {
  windowVisible: boolean;
  rendererPid: number | null;
  windows: { pid: number; visible: boolean; minimized: boolean }[];
};

const exec = promisify(execFile);

async function systemMemory() {
  const info = process.getSystemMemoryInfo();
  let available = info.free + (info.purgeable ?? 0);
  let osPressure: boolean | null = null;
  if (process.platform === "darwin") {
    const result = await exec("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { timeout: 2_000 }).catch(() => null);
    const level = Number(result?.stdout.trim());
    if (level === 1 || level === 2 || level === 4) osPressure = level > 1;
  } else if (process.platform === "linux") {
    const meminfo = await readFile("/proc/meminfo", "utf8").catch(() => "");
    const estimate = /^MemAvailable:\s+(\d+) kB/m.exec(meminfo);
    if (estimate) available = Number(estimate[1]);
  }
  return {
    total: bytes(info.total * 1024),
    free: bytes(info.free * 1024),
    used: bytes((info.total - info.free) * 1024),
    available: bytes(available * 1024),
    osPressure,
  };
}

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
export function startMemoryMonitor(context: () => MemoryContext, onPressure: (status: MemoryStatus | null) => void): MemoryMonitor {
  const directory = join(app.getPath("userData"), "diagnostics");
  const file = join(directory, "memory-usage.jsonl");
  let stopped = false;
  let writing = Promise.resolve();
  let system: Awaited<ReturnType<typeof systemMemory>> | undefined;
  const pressure = new MemoryPressure();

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
      const orbital = metrics.reduce((sum, metric) => sum + metric.workingSetSize, 0);
      if (!system || reason === "startup" || reason === "interval") {
        system = await systemMemory();
        const kind = pressure.update({ ...system, orbital });
        if (!stopped) onPressure(kind ? { kind, orbital, total: system.total } : null);
      }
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
        system,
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
