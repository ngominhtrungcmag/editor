/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type MemoryPressureKind = "system" | "orbital";

export type MemorySample = {
  total: number;
  available: number;
  orbital: number;
  /** A native system pressure signal, when available. */
  osPressure: boolean | null;
};

const MiB = 1024 ** 2;

/** Requires sustained pressure and a lower threshold for recovery. */
export class MemoryPressure {
  private current: MemoryPressureKind | null = null;
  private candidate: MemoryPressureKind | null = null;
  private samples = 0;

  update({ total, available, orbital, osPressure }: MemorySample): MemoryPressureKind | null {
    const systemThreshold = Math.max(512 * MiB, total * (this.current === "system" ? 0.12 : 0.08));
    const orbitalThreshold = Math.max(2048 * MiB, total * 0.40) * (this.current === "orbital" ? 0.85 : 1);
    const system = osPressure ?? available < systemThreshold;
    const next = system ? "system" : orbital >= orbitalThreshold ? "orbital" : null;
    if (next !== this.candidate) {
      this.candidate = next;
      this.samples = 1;
    } else if (this.samples < 2) {
      this.samples++;
    }
    if (this.samples === 2) this.current = next;
    return this.current;
  }
}
