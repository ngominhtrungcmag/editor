/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Counts the changes made to a world's nodes, so that a walk over the whole
// tree can tell that it would find what it found last time.

import * as audio from '../traits/audio';
import * as interaction from '../traits/interaction';
import * as media from '../traits/media';
import * as motion from '../traits/motion';
import * as node from '../traits/node';
import * as style from '../traits/style';
import * as text from '../traits/text';
import * as timing from '../traits/timing';
import * as transform from '../traits/transform';
import { ChildOf } from '../traits/relations';

import type { Trait, World } from 'koota';

// Written by the systems themselves on every pass.
const DERIVED = new Set<unknown>([transform.LocalTransform, transform.WorldTransform, transform.WorldBounds]);

// Whole modules rather than a list of traits: one added later counts by
// itself, and one that need not count only costs a walk.
const WATCHED = [audio, interaction, media, motion, node, style, text, timing, transform]
	.flatMap((traits) => Object.values(traits) as Trait[])
	.filter((trait) => !DERIVED.has(trait));

const revisions = new WeakMap<World, number>();

/** Notes a change made straight in a store, which no event reports. */
export function bumpRevision(world: World): void {
	revisions.set(world, getRevision(world) + 1);
}

/** Moves on with every trait and parent added, set or removed. */
export function getRevision(world: World): number {
	return revisions.get(world) ?? 0;
}

export function trackRevision(world: World): () => void {
	const bump = () => bumpRevision(world);
	const subs = [world.onAdd(ChildOf('*'), bump), world.onRemove(ChildOf('*'), bump)];
	for (const trait of WATCHED) {
		subs.push(world.onAdd(trait, bump), world.onChange(trait, bump), world.onRemove(trait, bump));
	}
	return () => {
		for (const unsubscribe of subs) unsubscribe();
	};
}
