/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Cache upkeep after structural changes (was part of api/utils.ts). Cache and
// KeyframeTrack.target are derived state, so they are written through stores
// without change events; the app observes the authoring writes instead.

import { store } from '../world/store';
import {
	Cache,
	Geometry, Group, AdjustmentLayer, ClipPath, Mask, Paint, Stroke, Shadow, Effect,
	TextRange, KeyframeTrack, Keyframe, Animation,
} from '../traits';
import { isStage, isNodeEntity } from '../queries/predicates';
import { childrenOf } from '../world/children';
import { getParentNode } from '../queries/hierarchy';
import { sortByFrame, sortByItemIndex } from '../utils/sort';
import { bubbleTimeRangeUp, propagateTimeRangeDown } from './timing';
import { resetAnimatedValues } from '../systems/motion';

import type { Entity, World } from 'koota';

// The JSX mount is synchronous. For wide parents, sort the completed list
// once instead of copying and sorting every prefix on attach and index writes.
const mounting = new WeakMap<World, Set<Entity>>();

export function isMountingChildren(world: World): boolean {
	return mounting.has(world);
}

export function batchMountChildren<T>(world: World, mount: () => T): T {
	if (mounting.has(world)) return mount();
	const pending = new Set<Entity>();
	mounting.set(world, pending);
	try {
		const result = mount();
		const cache = store(world, Cache);
		for (const parent of pending) {
			if (!world.has(parent) || !parent.has(Cache)) continue;
			cache.children[parent.id()] = childrenOf(world, parent).filter(isNodeEntity).sort(sortByItemIndex);
		}
		// Parent bounds can depend on the newly attached descendants.
		for (const parent of pending) {
			if (!world.has(parent)) continue;
			propagateTimeRangeDown(world, parent);
			bubbleTimeRangeUp(world, parent);
		}
		return result;
	} finally {
		mounting.delete(world);
	}
}

/**
 * Refresh the parent's Cache lists that the attached/detached entity
 * participates in. Call after a ChildOf change with the affected parent.
 * `exclude` drops one entity from the fresh lists: koota fires relation
 * remove events while the departing child is still present in the old
 * parent's queries.
 */
export function rebuildCaches(world: World, entity: Entity, parent: Entity | null, exclude: Entity | null = null) {
	if (parent === null || isStage(parent)) return;
	if (!parent.has(Cache)) parent.add(Cache);

	const cache = store(world, Cache);
	const pid = parent.id();
	let children: Entity[] | undefined;
	const collect = (match: (e: Entity) => boolean) => {
		children ??= childrenOf(world, parent).filter(e => e !== exclude);
		return children.filter(match);
	};

	if (entity.has(Geometry) || entity.has(Group) || entity.has(AdjustmentLayer)) {
		const pending = mounting.get(world);
		if (pending && (pending.has(parent) || (cache.children[pid]?.length ?? 0) >= 128)) {
			pending.add(parent);
		} else {
			cache.children[pid] = collect(isNodeEntity).sort(sortByItemIndex);
		}
	}

	if (entity.has(ClipPath)) {
		cache.clipPaths[pid] = collect(e => e.has(ClipPath))
			.sort(sortByItemIndex);
	}

	if (entity.has(Mask)) {
		cache.masks[pid] = collect(e => e.has(Mask))
			.sort(sortByItemIndex);
	}

	// A track attached directly, or carried by a sub-entity (a paint, stroke,
	// effect...) that is attached with tracks already under it: JSX builds
	// bottom-up, so a paint's tracks exist before the paint meets its node.
	if (entity.has(KeyframeTrack) || (!isNodeEntity(entity) && carriesKeyframeTrack(world, entity))) {
		const node = findClosestParentGeometry(parent);
		aggregateKeyframeTracks(world, node, exclude);
		resetAnimatedValues(world, node);
	}

	if (entity.has(Keyframe)) {
		cache.keyframes[pid] = collect(e => e.has(Keyframe))
			.sort(sortByFrame);
	}

	if (entity.has(Animation)) {
		cache.animations[pid] = collect(e => e.has(Animation))
			.sort(sortByItemIndex);
		resetAnimatedValues(world, parent);
	}

	// A geometry carrying Paint is not a fill of its parent: that is its own
	// intrinsic paint (see getIntrinsicPaint). Nor is a stroke: its Paint is
	// the outline's own. The paints under a stroke are filed here too, under
	// the stroke, which draws them through its line.
	if (entity.has(Paint) && !entity.has(Geometry) && !entity.has(Stroke)) {
		cache.fills[pid] = collect(e => e.has(Paint) && !e.has(Geometry) && !e.has(Stroke))
			.sort(sortByItemIndex);
	}

	if (entity.has(Stroke)) {
		cache.strokes[pid] = collect(e => e.has(Stroke))
			.sort(sortByItemIndex);
	}

	if (entity.has(Effect)) {
		cache.effects[pid] = collect(e => e.has(Effect) && !e.has(Shadow))
			.sort(sortByItemIndex);
	}

	if (entity.has(Shadow)) {
		cache.shadows[pid] = collect(e => e.has(Shadow) && !e.has(Effect))
			.sort(sortByItemIndex);
	}

	if (entity.has(TextRange)) {
		cache.textRanges[pid] = collect(e => e.has(TextRange))
			.sort(sortByItemIndex);
	}
}

/** Every list a `Cache` keeps, for the paths that cannot ask which one applies. */
const CACHE_LISTS = [
	'children', 'fills', 'shadows', 'strokes', 'effects',
	'textRanges', 'clipPaths', 'masks', 'keyframeTracks', 'keyframes', 'animations',
] as const;

/**
 * Drop `entity` from every list its parent kept it in. The detach path cannot
 * leave this to `rebuildCaches`, which files by trait: a destroy strips the
 * entity's traits *before* it fires the ChildOf removal, so by then nothing
 * says which lists the child was in and every branch is skipped. Membership
 * still says it, and dropping one entry needs no query and no re-sort.
 */
export function evictFromCaches(world: World, entity: Entity, parent: Entity | null): void {
	if (parent === null || isStage(parent) || !parent.has(Cache)) return;

	const cache = store(world, Cache);
	const pid = parent.id();

	for (const list of CACHE_LISTS) {
		const members = cache[list][pid];
		// A fresh array, not a splice: the lists are read as derived state, and
		// a new identity is the only signal a reader gets that one changed.
		if (members?.includes(entity)) {
			cache[list][pid] = members.filter((member) => member !== entity);
			// The motion system resets Computed only while motion remains, so
			// the last animation to leave must put the base values back itself
			// (rebuildCaches cannot: a destroy strips the traits it files by).
			if (list === 'animations' || list === 'keyframeTracks') {
				resetAnimatedValues(world, parent);
			}
		}
	}
}

/** Whether a KeyframeTrack sits under `entity`, short of any nested node. */
function carriesKeyframeTrack(world: World, entity: Entity): boolean {
	for (const child of childrenOf(world, entity)) {
		if (child.has(KeyframeTrack)) return true;
		if (isNodeEntity(child)) continue;
		if (carriesKeyframeTrack(world, child)) return true;
	}
	return false;
}

/** Nearest self-or-ancestor node entity (geometry, group, adjustment layer). */
export function findClosestParentGeometry(entity: Entity): Entity | null {
	let current: Entity | null = entity;
	while (current) {
		if (isNodeEntity(current)) {
			return current;
		}
		current = getParentNode(current);
	}
	return null;
}

/**
 * Collect every KeyframeTrack under a node, stopping at nested nodes (each
 * enclosing node owns its own cache entry). Refreshes the denormalised
 * `target` field on each track so consumers iterating the cache can look up
 * the animated entity without walking ChildOf.
 */
export function aggregateKeyframeTracks(world: World, node: Entity | null, exclude: Entity | null = null): void {
	if (node === null) return;
	if (!node.has(Cache)) node.add(Cache);

	const keyframeTrack = store(world, KeyframeTrack);
	const tracks: Entity[] = [];

	const walk = (entity: Entity) => {
		for (const child of childrenOf(world, entity)) {
			if (child === exclude) continue;
			if (child.has(KeyframeTrack)) {
				keyframeTrack.target[child.id()] = getParentNode(child);
				tracks.push(child);
				continue;
			}
			// Stop at nested nodes; each owns its own cache entry.
			if (isNodeEntity(child)) continue;
			walk(child);
		}
	};

	walk(node);
	store(world, Cache).keyframeTracks[node.id()] = tracks;
}
