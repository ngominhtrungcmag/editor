/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one reducer both sides share: the host folds it over `events.jsonl`
// for snapshots, the UI folds it over the live stream. Pure, and cheap
// enough to run per delta — item lookups are by id from the end, where
// the open items are.

import type { ChatEvent, ChatSummary, Item, PendingRequest, Usage } from "./protocol";

export type Transcript = {
  items: Item[];
  /** The question the harness is waiting on, if any. */
  pending: PendingRequest | null;
  /** The running turn, if any. */
  turnId: string | null;
  /** The chat summary as of the last `chat.updated`; null until one arrives. */
  chat: ChatSummary | null;
  /** Tokens over the chat's life; null until a harness reports some. */
  usage: Usage | null;
};

export const EMPTY_TRANSCRIPT: Transcript = Object.freeze({
  items: [],
  pending: null,
  turnId: null,
  chat: null,
  usage: null,
}) as Transcript;

/** Prevent a runaway model response from pinning unbounded text in every chat view. */
export const ITEM_TEXT_MAX = 2 * 1024 * 1024;
/** Base64 image data is retained in snapshots and the on-disk event log. */
export const ITEM_IMAGE_DATA_MAX = 4 * 1024 * 1024;

export function truncateItemText(item: Item): Item {
  if (item.kind !== "user" && item.kind !== "assistant" && item.kind !== "reasoning") return item;
  if (item.text.length <= ITEM_TEXT_MAX) return item;
  return { ...item, text: `${item.text.slice(0, ITEM_TEXT_MAX - 1)}…` };
}

/** Keeps a chat's total retained tool-result image data bounded. */
export function truncateItemImages(items: Item[], item: Item): Item {
  if (item.kind !== "tool" || !item.images?.length) return item;
  const replaced = items.find((entry) => entry.id === item.id);
  let remaining = ITEM_IMAGE_DATA_MAX - items.reduce((total, entry) => total + (entry.kind === "tool" ? entry.images?.reduce((sum, image) => sum + image.data.length, 0) ?? 0 : 0), 0)
    + (replaced?.kind === "tool" ? replaced.images?.reduce((sum, image) => sum + image.data.length, 0) ?? 0 : 0);
  const images = [];
  for (const image of item.images) {
    if (image.data.length > remaining) continue;
    images.push(image);
    remaining -= image.data.length;
  }
  return images.length ? { ...item, images } : (() => {
    const { images: _images, ...withoutImages } = item;
    return withoutImages;
  })();
}

export function emptyTranscript(): Transcript {
  return { items: [], pending: null, turnId: null, chat: null, usage: null };
}

function findLast(items: Item[], id: string): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.id === id) return i;
  }
  return -1;
}

/** Puts `item` at the index its id already holds, or appends it. */
function upsert(items: Item[], item: Item): Item[] {
  const index = findLast(items, item.id);
  if (index < 0) return [...items, item];
  const next = items.slice();
  next[index] = item;
  return next;
}

export function reduce(state: Transcript, event: ChatEvent): Transcript {
  switch (event.type) {
    case "turn.started":
      return { ...state, items: upsert(state.items, truncateItemText(event.user)), turnId: event.turnId, pending: null };

    case "item.started":
      return { ...state, items: upsert(state.items, truncateItemImages(state.items, truncateItemText(event.item))) };

    case "item.delta": {
      const index = findLast(state.items, event.itemId);
      if (index < 0) return state;
      const item = state.items[index]!;
      if (item.kind !== "assistant" && item.kind !== "reasoning") return state;
      const next = state.items.slice();
      const room = ITEM_TEXT_MAX - item.text.length;
      if (room <= 0) return state;
      next[index] = { ...item, text: `${item.text}${event.text.slice(0, room)}` };
      return { ...state, items: next };
    }

    case "item.completed":
      return { ...state, items: upsert(state.items, truncateItemImages(state.items, truncateItemText(event.item))) };

    case "turn.completed": {
      // Whatever was still running when the turn ended did not finish.
      let items = state.items;
      if (event.status !== "completed") {
        items = items.map((item) =>
          item.kind === "tool" && item.status === "running" ? { ...item, status: "failed" } : item,
        );
      }
      return { ...state, items, turnId: null, pending: null };
    }

    case "usage": {
      const { context, input, cached, output } = event.usage;
      const total = state.usage ?? { input: 0, cached: 0, output: 0 };
      return { ...state, usage: { context, input: total.input + input, cached: total.cached + cached, output: total.output + output } };
    }

    case "request.opened":
      return { ...state, pending: event.request };

    case "request.resolved":
      return state.pending?.id === event.requestId ? { ...state, pending: null } : state;

    case "chat.updated":
      return { ...state, chat: event.chat };
  }
}

/** Folds many events, in order. */
export function reduceAll(state: Transcript, events: Iterable<ChatEvent>): Transcript {
  let next = state;
  for (const event of events) next = reduce(next, event);
  return next;
}

/** Whether an event belongs in the on-disk log (deltas and requests do not). */
export function isPersistedEvent(event: ChatEvent): boolean {
  return event.type === "turn.started" || event.type === "item.completed" || event.type === "turn.completed" || event.type === "usage";
}
