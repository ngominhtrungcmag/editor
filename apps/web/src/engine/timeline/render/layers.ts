/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
	Computed,
	Hovering,
	Sequential,
	buildTimelineLayers,
	store,
	childrenOf, isNodeEntity,
} from '@orbital/runtime';

import { getNodeHeight, getRowTransform, getSubtreeHeight } from '../layout';
import { RULER_HEIGHT } from '../config';
import { getResolution, getScrollY, getViewport, pixelsToFrames } from '../view';
import { isDragging } from '../drag';
import { getClipAlpha, renderClip } from './clip';
import { renderKeyframeTrack } from './keyframes';

import type { Entity, World } from 'koota';
import type { TimelineNode } from '@orbital/runtime';
import type { RowCursor } from '../layout';
import type { TimelineSurfaceState } from '../surface';

// A little either side of the viewport, so a clip does not pop in at the
// moment its edge crosses the boundary.
const VIEWPORT_PADDING = 10;

/**
 * The rows of the scene on show, top to bottom. The tree comes from the
 * runtime; what happens here is the geometry — how tall each row is, where
 * the walk has got to, and which rows are near enough to the viewport, in time
 * and down the list, to be worth drawing at all.
 */
export function renderLayers(world: World, scene: Entity, surface: TimelineSurfaceState): void {
	const ctx = surface.ctx;
	if (!ctx) return;

	const resolution = getResolution(world, scene);
	const [left, right] = getViewport(world, scene, surface.layout.width);
	const minFrame = pixelsToFrames(left - VIEWPORT_PADDING, resolution);
	const maxFrame = pixelsToFrames(right + VIEWPORT_PADDING, resolution);

	// Rows out of sight are laid out but not drawn. While the pointer is held
	// they all are: a drag or a marquee acts on a clip as it is drawn, also
	// when it has been scrolled away.
	const position = surface.pointer?.position;
	const held = !!position && position.state !== 'idle';
	const minTop = held ? -Infinity : getScrollY(world, scene) - VIEWPORT_PADDING;
	const maxTop = held ? Infinity : getScrollY(world, scene) + surface.layout.height - RULER_HEIGHT + VIEWPORT_PADDING;
	const inView = (height: number) => row.top + height >= minTop && row.top <= maxTop;

	const computed = store(world, Computed);
	const row: RowCursor = { top: 0, height: 0 };

	ctx.save();

	const walk = (nodes: TimelineNode[], parent: Entity | null): void => {
		for (const node of nodes) {
			// Every row left is further down.
			if (row.top > maxTop) return;

			if (node.kind === 'keyframe-track') {
				row.height = getNodeHeight(node);
				if (inView(row.height)) renderKeyframeTrack(world, scene, surface, node.entity, row);
				row.top += row.height;
				continue;
			}

			// A sub-item is a label in the DOM column and nothing on the
			// canvas; what hangs under it is what matters here.
			if (node.kind === 'sub-item') {
				row.top += getNodeHeight(node);
				walk(node.children, parent);
				continue;
			}

			const start = computed.start[node.entity.id()] ?? 0;
			const end = computed.end[node.entity.id()] ?? 0;

			// Off screen in time: the whole subtree can be skipped, since an
			// expanded child is drawn within its parent's row.
			if (end < minFrame || start > maxFrame) {
				row.top += getSubtreeHeight(node);
				continue;
			}

			// The children of a sequence are drawn in the sequence's own row
			// (see `renderRow`), so they are not rows of their own.
			const height = getNodeHeight(node);
			if ((parent === null || !parent.has(Sequential)) && inView(height)) {
				renderRow(world, scene, surface, node, row);
			}

			row.top += height;
			walk(node.children, node.entity);
		}
	};

	walk(buildTimelineLayers(world, scene), null);

	ctx.restore();
}

/**
 * One row. A clip is drawn as itself; a sequence is drawn as its children
 * side by side along the row, since a sequence has no time of its own to
 * show and its point is that its children share one line.
 */
function renderRow(
	world: World,
	scene: Entity,
	surface: TimelineSurfaceState,
	node: TimelineNode,
	row: RowCursor,
): void {
	const ctx = surface.ctx!;

	const transform = getRowTransform(world, scene, row.top);
	if (!transform) return;

	ctx.setTransform(transform);

	row.height = getNodeHeight(node);
	ctx.globalAlpha = getClipAlpha(node.entity);

	if (node.entity.has(Hovering)) {
		const [left, right] = getViewport(world, scene, surface.layout.width);
		ctx.globalAlpha = 0.5;
		ctx.fillStyle = surface.colors.background.accent;
		ctx.fillRect(left, 0, right - left, row.height);
		ctx.globalAlpha = 1;
	}

	if (!node.entity.has(Sequential)) {
		renderClip(world, scene, surface, node.entity, row);
		return;
	}

	// A clip being dragged is drawn after the ones it is passing over, so it
	// stays on top of them for as long as it is moving.
	const children = childrenOf(world, node.entity).filter(isNodeEntity);

	for (const child of children) {
		if (!isDragging(child)) renderClip(world, scene, surface, child, row);
	}
	for (const child of children) {
		if (isDragging(child)) renderClip(world, scene, surface, child, row);
	}
}
