/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Parent → children index. koota caches every query that pairs ChildOf(parent)
// with other parameters (one per parent, kept forever) and re-checks all of
// them on each ChildOf add/remove: O(entities²) on a large document. This
// index answers the same question in O(children) without creating queries.

import { ChildOf } from '../traits';

import type { Entity, World } from 'koota';

const indexes = new WeakMap<World, Map<Entity, Set<Entity>>>();
const disposers = new WeakMap<World, () => void>();

/**
 * Keep the parent → children index of `world` current. Idempotent; returns
 * an unsubscribe that also drops the index.
 */
export function trackChildren(world: World): () => void {
	const existing = disposers.get(world);
	if (existing) return existing;

	const index = new Map<Entity, Set<Entity>>();
	const link = (child: Entity, parent: Entity) => {
		let children = index.get(parent);
		if (!children) index.set(parent, children = new Set());
		children.add(child);
	};

	for (const child of world.query(ChildOf('*'))) {
		const parent = child.targetFor(ChildOf);
		if (parent !== undefined) link(child, parent);
	}

	const unAdd = world.onAdd(ChildOf('*'), link);
	// Remove fires before koota unlinks, so the index leads every later subscriber.
	const unRemove = world.onRemove(ChildOf('*'), (child, parent) => {
		const children = index.get(parent);
		if (!children) return;
		children.delete(child);
		if (children.size === 0) index.delete(parent);
	});

	const dispose = () => {
		unAdd();
		unRemove();
		indexes.delete(world);
		disposers.delete(world);
	};
	indexes.set(world, index);
	disposers.set(world, dispose);
	return dispose;
}

/** The children of `parent` in attach order, as a fresh array safe to mutate the world over. */
export function childrenOf(world: World, parent: Entity): Entity[] {
	if (!indexes.has(world)) trackChildren(world);
	const children = indexes.get(world)!.get(parent);
	return children ? [...children] : [];
}
