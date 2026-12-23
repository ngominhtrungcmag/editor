/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The empty space between two clips of a sequence, and closing it the way
 * Premiere's Ripple Delete does: right-click the gap, and the clip on its
 * right (and everything after it in that sequence) moves left by the gap's
 * length, butting against the clip on its left.
 */

import { createSignal } from 'solid-js';
import {
	AdjustmentLayer,
	Computed,
	Geometry,
	Group,
	childrenOf,
	getSceneAncestor,
	getTimelineOrigin,
	isSequence,
	store,
} from '@orbital/runtime';
import { toast } from 'somoto';

import { getDocumentEditor } from '../editor';
import { authoredTime, moveEntityTo } from '../timing';

import type { Entity, World } from 'koota';

/** A gap in `sequence`, in timeline frames. */
export type TimelineGap = { sequence: Entity; startFrame: number; endFrame: number };

/** The gap under the last right-click, read by the Ripple Delete command. */
const [pendingGap, setPendingGap] = createSignal<TimelineGap | null>(null);
export { pendingGap, setPendingGap };

/**
 * Closes `gap`. `all` is Premiere's Ripple Delete: every clip in the scene
 * that starts after the gap moves left, so all tracks ripple together. `layer`
 * is its "Close Gap": only the clips of the track the gap is on move.
 *
 * Refused when a clip on another track runs into the gap and the ones after it
 * would land on top of it: a sequence cannot hold the overlap.
 */
export function rippleDeleteGap(world: World, gap: TimelineGap, mode: 'all' | 'layer' = 'all'): void {
	const length = gap.endFrame - gap.startFrame;
	if (length <= 0) return;

	const computed = store(world, Computed);
	const moved: Entity[] = [];
	let blocked = false;

	const collect = (parent: Entity): void => {
		const clips = childrenOf(world, parent).filter((child) => child.has(Geometry) || child.has(Group) || child.has(AdjustmentLayer));
		let stayEnd = Number.NEGATIVE_INFINITY;
		let moveStart = Number.POSITIVE_INFINITY;

		for (const clip of clips) {
			const start = computed.start[clip.id()] ?? 0;
			// A clip's children are placed against it and travel along. A
			// sequence stays, and its clips move within it.
			if (start >= gap.endFrame && !isSequence(clip)) {
				moved.push(clip);
				moveStart = Math.min(moveStart, start);
			} else {
				stayEnd = Math.max(stayEnd, computed.end[clip.id()] ?? 0);
				if (mode === 'all') collect(clip);
			}
		}
		if (isSequence(parent) && stayEnd > moveStart - length) blocked = true;
	};
	collect(mode === 'layer' ? gap.sequence : getSceneAncestor(gap.sequence) ?? gap.sequence);

	if (blocked) {
		toast.error('Another track has a clip in this gap', { description: 'Use "Close gap (this layer)" to move only this track.' });
		return;
	}

	for (const clip of moved) {
		moveEntityTo(world, clip, getTimelineOrigin(clip) + (authoredTime(world, clip, 'start') ?? 0) - length);
	}
	if (moved.length) getDocumentEditor(world).select(moved);
}
