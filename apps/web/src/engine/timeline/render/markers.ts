/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { RULER_HEIGHT } from '../config';
import { framesToPixels, getResolution, getScrollX, pixelsToFrames } from '../view';

import type { Entity, World } from 'koota';
import type { TimelineSurfaceState } from '../surface';

const MARKER_HIT_WIDTH = 10;
const MARKER_LINE_TOP = 2;
const MARKER_LABEL_Y = 11;

/** Draws project markers/events and commits a drag as one history command. */
export function renderMarkers(world: World, _scene: Entity, surface: TimelineSurfaceState): void {
	const { ctx, pointer } = surface;
	const state = surface.timelineState?.();
	if (!ctx || !pointer || !state) return;

	const resolution = getResolution(world, _scene);
	const scrollX = getScrollX(world, _scene);

	ctx.save();
	ctx.translate(-(scrollX * resolution), 0);

	const previewFrame = surface.markerDrag?.frame;
	for (const marker of state.markers) {
		const frame = surface.markerDrag?.id === marker.id ? previewFrame ?? marker.frame : marker.frame;
		const x = framesToPixels(frame, resolution);
		const color = marker.color ?? (marker.kind === 'event' ? '#f59e0b' : '#60a5fa');

		ctx.strokeStyle = color;
		ctx.fillStyle = color;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(x, MARKER_LINE_TOP);
		ctx.lineTo(x, ctx.canvas.height);
		ctx.stroke();
		ctx.beginPath();
		ctx.moveTo(x, MARKER_LINE_TOP);
		ctx.lineTo(x - 5, MARKER_LINE_TOP + 6);
		ctx.lineTo(x + 5, MARKER_LINE_TOP + 6);
		ctx.closePath();
		ctx.fill();

		ctx.font = '500 9px Inter';
		ctx.textAlign = 'left';
		ctx.textBaseline = 'middle';
		ctx.fillText(marker.label, x + 7, MARKER_LABEL_Y);

		const hit = pointer.scope('timeline-marker').region(
			x - MARKER_HIT_WIDTH / 2,
			0,
			MARKER_HIT_WIDTH,
			RULER_HEIGHT,
			marker.id,
		);

		if (hit.pressed) {
			surface.markerDrag = { id: marker.id, frame: marker.frame };
		}
	}

	const drag = surface.markerDrag;
	if (drag && pointer.position && pointer.position.state !== 'idle') {
		drag.frame = Math.max(0, pixelsToFrames(
			pointer.position.currentX + scrollX * resolution,
			resolution,
		));

		if (pointer.position.state === 'lifted') {
			surface.executeTimelineCommand?.({
				type: 'move-marker',
				markerId: drag.id,
				frame: drag.frame,
			});
			surface.markerDrag = null;
		}
	}

	ctx.restore();
}
