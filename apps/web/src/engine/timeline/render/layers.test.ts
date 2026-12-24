/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from 'vitest';

import type { Entity, World } from 'koota';
import type { TimelineSurfaceState } from '../surface';

type Row = { entity: { id(): number; has(): boolean; get(): undefined }; kind: string; children: Row[] };

const state = vi.hoisted(() => ({ rows: [] as unknown[], scrollY: 0, drawn: [] as [number, number][] }));

vi.mock('@orbital/runtime', () => ({
	Computed: 'computed', Hovering: 'hovering', Sequential: 'sequential',
	buildTimelineLayers: () => state.rows,
	childrenOf: () => [], isNodeEntity: () => true,
	store: () => ({ start: [], end: [] }),
}));
vi.mock('../layout', () => ({
	getNodeHeight: (node: Row) => (node.kind === 'geometry' ? 40 : 20),
	getSubtreeHeight: () => 40,
	getRowTransform: () => ({}),
}));
vi.mock('../view', () => ({
	getResolution: () => 1, getScrollY: () => state.scrollY, getViewport: () => [0, 500], pixelsToFrames: (x: number) => x,
}));
vi.mock('../config', () => ({ RULER_HEIGHT: 30 }));
vi.mock('../drag', () => ({ isDragging: () => false }));
const draw = (_: unknown, __: unknown, ___: unknown, entity: Row['entity'], row: { top: number }) => state.drawn.push([entity.id(), row.top]);
vi.mock('./clip', () => ({ getClipAlpha: () => 1, renderClip: (...args: Parameters<typeof draw>) => draw(...args) }));
vi.mock('./keyframes', () => ({ renderKeyframeTrack: (...args: Parameters<typeof draw>) => draw(...args) }));

import { renderLayers } from './layers';

const row = (id: number, kind = 'geometry', children: Row[] = []): Row =>
	({ entity: { id: () => id, has: () => false, get: () => undefined }, kind, children });

/** What is drawn on a 200px canvas, 170 of it rows, with the pointer as given. */
function render(pointer: object | null = { state: 'idle' }): [number, number][] {
	state.drawn = [];
	const ctx = { save: vi.fn(), restore: vi.fn(), setTransform: vi.fn() };
	renderLayers({} as World, {} as Entity, { ctx, layout: { width: 500, height: 200 }, pointer: { position: pointer } } as unknown as TimelineSurfaceState);
	return state.drawn;
}

beforeEach(() => {
	state.scrollY = 0;
	state.rows = Array.from({ length: 100 }, (_, i) => row(i));
});

it('draws only the rows in sight, where they were', () => {
	expect(render()).toEqual([[0, 0], [1, 40], [2, 80], [3, 120], [4, 160]]);
	state.scrollY = 2000;
	expect(render(null)[0]).toEqual([49, 1960]);
	expect(state.drawn).toHaveLength(6);
});

it('counts the rows it skips, expanded ones and keyframe tracks included', () => {
	state.rows = [row(0, 'geometry', [row(1, 'keyframe-track'), row(2)]), row(3), row(4, 'keyframe-track')];
	state.scrollY = 115;
	expect(render()).toEqual([[3, 100], [4, 140]]);
});

it('draws every row while the pointer is held', () => {
	expect(render({ state: 'pressing' })).toHaveLength(100);
	expect(render({ state: 'lifted' })).toHaveLength(100);
});
