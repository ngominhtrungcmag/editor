/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { $internal, createWorld, trait, unpackEntity } from 'koota';
import { expect, it } from 'vitest';

it('keeps only live handles in the query sparse array', () => {
	const Member = trait();
	const world = createWorld();
	try {
		const original = world.spawn(Member);
		const survivor = world.spawn(Member);
		world.query(Member);

		const query = [...world[$internal].queriesHashMap.values()].find(({ entities }) => entities.has(original));
		expect(query).toBeDefined();
		const entities = query!.entities;
		const sparse = entities.sparse;
		expect(Array.isArray(sparse)).toBe(true);
		expect(sparse[original]).toBe(0);
		expect(sparse[survivor]).toBe(1);

		original.destroy();
		expect([...world.query(Member)]).toEqual([survivor]);
		expect.soft(Object.hasOwn(sparse, original)).toBe(false);
		expect(sparse[survivor]).toBe(0);

		const recycled = world.spawn(Member);
		expect(unpackEntity(recycled).entityId).toBe(unpackEntity(original).entityId);
		expect(unpackEntity(recycled).generation).not.toBe(unpackEntity(original).generation);
		expect(sparse[recycled]).toBe(1);

		// Sorting after a swap must consider only the live dense entries.
		survivor.destroy();
		expect([...world.query(Member)]).toEqual([recycled]);
		entities.sort();
		expect.soft(entities.dense).toEqual([recycled]);
		expect.soft(sparse[recycled]).toBe(0);
		expect.soft(Object.hasOwn(sparse, survivor)).toBe(false);

		// Handles with the world ID sign bit set become non-index array keys.
		const signed = recycled | 0x80000000;
		entities.add(signed);
		entities.sort();
		expect.soft(entities.dense).toEqual([signed, recycled]);
		expect.soft(sparse[signed]).toBe(0);
		expect.soft(sparse[recycled]).toBe(1);

		entities.clear();
		entities.sort();
		expect(entities.sparse).toBe(sparse);
		expect.soft(Object.keys(sparse)).toEqual([]);
		expect.soft(sparse.length).toBe(0);
		expect(entities.dense).toEqual([]);
		entities.add(recycled);
		expect(sparse[recycled]).toBe(0);
	} finally {
		world.destroy();
	}
});
