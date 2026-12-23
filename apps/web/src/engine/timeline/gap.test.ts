/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'somoto';

import type { Entity, World } from 'koota';

type Node = { kind: string; start: number; end: number; origin: number; authored: number; children: Node[]; parent?: Node };
const nodes: Node[] = [];

vi.mock('@orbital/runtime', () => ({
	AdjustmentLayer: 'adjustment', Geometry: 'geometry', Group: 'group', Computed: 'computed',
	childrenOf: (_: unknown, node: Node) => node.children,
	getSceneAncestor: () => nodes[0],
	getTimelineOrigin: (node: Node) => node.parent?.origin ?? 0,
	isSequence: (node: Node) => node.kind === 'sequence',
	store: () => ({ start: nodes.map((n) => n.start), end: nodes.map((n) => n.end) }),
}));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));
vi.mock('../editor', () => ({ getDocumentEditor: () => ({ select: vi.fn() }) }));
const moves = vi.hoisted(() => new Map<unknown, number>());
vi.mock('../timing', () => ({
	authoredTime: (_: unknown, node: Node) => node.authored,
	moveEntityTo: (_: unknown, node: Node, frame: number) => moves.set(node, frame),
}));

import { rippleDeleteGap } from './gap';

/** A node at scene frames [start, end); `origin` is where its own children count from. */
function add(parent: Node | undefined, kind: string, start: number, end: number, origin = start): Node {
	const node: Node = { kind, start, end, origin, authored: start - (parent?.origin ?? 0), children: [], parent };
	const id = nodes.push(node) - 1;
	Object.assign(node, { id: () => id, has: (trait: string) => trait === (kind === 'sequence' ? 'group' : kind) });
	parent?.children.push(node);
	return node;
}

const close = (sequence: Node, startFrame: number, endFrame: number, mode?: 'all' | 'layer') =>
	rippleDeleteGap({} as World, { sequence: sequence as unknown as Entity, startFrame, endFrame }, mode);

let scene: Node;
beforeEach(() => {
	nodes.length = 0;
	moves.clear();
	vi.clearAllMocks();
	scene = add(undefined, 'scene', 0, 200, 0);
});

it('measures clips in scene frames inside an offset sequence', () => {
	const track = add(scene, 'sequence', 50, 120);
	add(track, 'geometry', 50, 70);
	const after = add(track, 'geometry', 90, 120);
	close(track, 70, 90);
	expect([...moves]).toEqual([[after, 70]]);
});

it('ripples other tracks, and moves a nested clip only with its parent', () => {
	const track = add(scene, 'sequence', 0, 60, 0);
	add(track, 'geometry', 0, 20);
	const after = add(track, 'geometry', 40, 60);
	const other = add(scene, 'geometry', 50, 90);
	add(other, 'geometry', 60, 70);
	close(track, 20, 40);
	expect([...moves]).toEqual([[after, 20], [other, 30]]);
});

it('refuses to push clips onto one that runs into the gap, but closes the one track', () => {
	const track = add(scene, 'sequence', 0, 60, 0);
	add(track, 'geometry', 0, 20);
	const after = add(track, 'geometry', 40, 60);
	const other = add(scene, 'sequence', 0, 90, 0);
	add(other, 'geometry', 0, 45);
	add(other, 'geometry', 45, 90);
	close(track, 20, 40);
	expect(moves.size).toBe(0);
	expect(toast.error).toHaveBeenCalledOnce();
	close(track, 20, 40, 'layer');
	expect([...moves]).toEqual([[after, 20]]);
});
