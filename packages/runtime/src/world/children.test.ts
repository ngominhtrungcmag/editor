/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';
import { $internal, createWorld } from 'koota';

import { childrenOf, trackChildren } from './children';
import { createRuntimeWorld } from './create-world';
import {
	ChildOf, Geometry, Group, Keyframe, KeyframeTrack, Paint, Root, Scene,
} from '../traits';

import type { World } from 'koota';

// koota caps live worlds at 16, so every test hands its world back.
const worlds: World[] = [];
const track = <T extends World>(world: T): T => (worlds.push(world), world);
afterEach(() => {
	for (const world of worlds.splice(0)) world.destroy();
});

const cachedQueries = (world: World): number =>
	(world as unknown as { [$internal]: { queriesHashMap: Map<string, unknown> } })[$internal].queriesHashMap.size;

describe('childrenOf', () => {
	it('lists children in attach order, seeding what existed before tracking', () => {
		const world = track(createWorld());
		const parent = world.spawn();
		const a = world.spawn(ChildOf(parent));
		trackChildren(world);
		const b = world.spawn(ChildOf(parent));
		const c = world.spawn(ChildOf(parent));

		expect(childrenOf(world, parent)).toEqual([a, b, c]);
		expect(childrenOf(world, a)).toEqual([]);
	});

	it('tracks lazily on first use', () => {
		const world = track(createWorld());
		const parent = world.spawn();
		const a = world.spawn(ChildOf(parent));
		expect(childrenOf(world, parent)).toEqual([a]);
		const b = world.spawn(ChildOf(parent));
		expect(childrenOf(world, parent)).toEqual([a, b]);
	});

	it('moves a child on re-parent and drops it on remove', () => {
		const world = track(createWorld());
		trackChildren(world);
		const p1 = world.spawn();
		const p2 = world.spawn();
		const child = world.spawn(ChildOf(p1));

		child.add(ChildOf(p2));
		expect(childrenOf(world, p1)).toEqual([]);
		expect(childrenOf(world, p2)).toEqual([child]);

		child.remove(ChildOf(p2));
		expect(childrenOf(world, p2)).toEqual([]);
	});

	it('empties out when a parent is destroyed (orphans cascade)', () => {
		const world = track(createWorld());
		trackChildren(world);
		const root = world.spawn();
		const mid = world.spawn(ChildOf(root));
		const leaf = world.spawn(ChildOf(mid));
		const other = world.spawn();
		const kept = world.spawn(ChildOf(other));

		mid.destroy();
		expect(world.has(leaf)).toBe(false);
		expect(childrenOf(world, root)).toEqual([]);
		expect(childrenOf(world, mid)).toEqual([]);
		expect(childrenOf(world, other)).toEqual([kept]);
	});

	it('returns a snapshot the caller can mutate the world over', () => {
		const world = track(createWorld());
		const parent = world.spawn();
		const kids = [world.spawn(ChildOf(parent)), world.spawn(ChildOf(parent))];

		const snapshot = childrenOf(world, parent);
		for (const child of snapshot) child.destroy();
		world.spawn(ChildOf(parent));

		expect(snapshot).toEqual(kids);
		expect(childrenOf(world, parent)).toHaveLength(1);
	});

	it('stops updating and forgets the index after unsubscribe', () => {
		const world = track(createWorld());
		const dispose = trackChildren(world);
		expect(trackChildren(world)).toBe(dispose);
		const parent = world.spawn();
		world.spawn(ChildOf(parent));
		dispose();
		// A fresh call re-seeds from the world rather than reading a stale index.
		const late = world.spawn(ChildOf(parent));
		expect(childrenOf(world, parent)).toHaveLength(2);
		expect(childrenOf(world, parent)[1]).toBe(late);
	});
});

describe('runtime world with a large tree', () => {
	// Before the index, each specific-parent query was cached for good and
	// re-checked on every ChildOf change: the count grew with the entities.
	it('keeps the koota query cache constant while building and destroying ~3,600 entities', () => {
		const world = track(createRuntimeWorld('children-test'));
		const stage = world.get(Root)!;
		const baseline = cachedQueries(world);

		const scene = world.spawn(Scene, Group, ChildOf(stage));
		let count = 1;
		for (let g = 0; g < 100; g++) {
			const group = world.spawn(Group, ChildOf(scene));
			count++;
			for (let s = 0; s < 5; s++) {
				const shape = world.spawn(Geometry, ChildOf(group));
				world.spawn(Paint, ChildOf(shape));
				const trackEntity = world.spawn(KeyframeTrack({ property: 'opacity' }), ChildOf(shape));
				for (let k = 0; k < 4; k++) world.spawn(Keyframe({ time: k * 10, value: k }), ChildOf(trackEntity));
				count += 7;
			}
		}

		expect(count).toBeGreaterThan(3000);
		expect(childrenOf(world, scene)).toHaveLength(100);
		const built = cachedQueries(world);
		expect(built).toBeLessThan(150);

		scene.destroy();
		expect(childrenOf(world, stage)).not.toContain(scene);
		expect(cachedQueries(world)).toBeLessThan(150);
		expect(cachedQueries(world) - baseline).toBeLessThan(150);
	});
});
