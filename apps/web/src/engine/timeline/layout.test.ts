/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';

import type { TimelineNode } from '@orbital/runtime';

vi.mock('@orbital/runtime', () => ({ ClipHeight: 'height', Timeline: 'timeline', store: vi.fn() }));
vi.mock('./config', () => ({ DEFAULT_CLIP_HEIGHT: 40, KEYFRAME_TRACK_HEIGHT: 20 }));

import { getRowsBetween } from './layout';

const node = (id: number, kind = 'geometry', children: TimelineNode[] = [], height?: number) =>
	({ entity: { id, get: () => height && { value: height } }, kind, children }) as unknown as TimelineNode;
const ids = (nodes: TimelineNode[], top: number, bottom: number) =>
	[...getRowsBetween(nodes, top, bottom)].map((entity) => (entity as unknown as { id: number }).id);

it('finds the rows in a stretch of the list, expanded ones included', () => {
	// Tops: 0, 40, 60, 100, 200.
	const rows = [node(0, 'geometry', [node(1, 'keyframe-track'), node(2)]), node(3, 'geometry', [], 100), node(4)];
	expect(ids(rows, -400, 1000)).toEqual([0, 1, 2, 3, 4]);
	expect(ids(rows, 50, 90)).toEqual([1, 2]);
	expect(ids(rows, 130, 150)).toEqual([3]);
	expect(ids(rows, 500, 600)).toEqual([]);
	expect(ids([], 0, 100)).toEqual([]);
});
