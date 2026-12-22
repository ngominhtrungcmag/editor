/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type MeterSlot<T> = {
  layer: T | undefined;
  /** Chosen by hand: it stays on its layer through silence. */
  pinned: boolean;
};

/**
 * The layers the two meters show. A slot nobody chose follows what sounds at
 * the playhead, and keeps its layer while nothing else does.
 */
export function resolveMeterSlots<T>(
  layers: T[],
  sounding: T[],
  left: MeterSlot<T>,
  right: MeterSlot<T>,
): { left: MeterSlot<T>; right: MeterSlot<T> } {
  const resolve = (slot: MeterSlot<T>, sibling: T | undefined): MeterSlot<T> => {
    const present = slot.layer !== undefined && layers.includes(slot.layer);
    if (present && (slot.pinned || sounding.includes(slot.layer!))) return slot;

    const layer = sounding.find((candidate) => candidate !== sibling)
      ?? (present ? slot.layer : layers.find((candidate) => candidate !== sibling));
    return { layer, pinned: false };
  };

  // A layer that is gone holds no claim on the sibling's choice.
  const nextRight = resolve(right, left.layer);
  const nextLeft = resolve(left, nextRight.layer);
  return { left: nextLeft, right: nextRight };
}
