/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The timeline's own canvas, on the world beside the stage's own
 * (`RenderSurface`). A second surface rather than a second world: the
 * timeline shows the same entities the canvas does, only against time
 * instead of space.
 *
 * Interaction here is immediate-mode — a render function asks the pointer
 * about the rectangle it is about to draw and acts on the answer in the same
 * breath (see `./pointer`). That is not how the stage works, where the render
 * pass leaves `HitRegions` behind for the input system to dispatch against;
 * the difference is that a clip's rectangle *is* the drawing, so naming it a
 * second time buys nothing.
 *
 * Held as one mutable object rather than a trait of fields, since a render
 * pass writes to it as it goes (which row it is in, what the cursor should
 * be) and none of it is worth an event.
 */

import { trait } from 'koota';

import { COLORS } from './constants';

import type { CursorType } from '@/hooks/use-cursor';
import type { TimelinePointer } from './pointer';
import type {
	TimelineCommandInput,
	TimelineCommandResult,
	TimelineState,
} from '@orbital/runtime';

/** The drag rectangle, in CSS pixels of the timeline canvas. */
export type Marquee = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type TimelineSurfaceState = {
	canvas: HTMLCanvasElement | null;
	ctx: CanvasRenderingContext2D | null;
	pointer: TimelinePointer | null;
	/** The canvas parent's box, which is what everything is laid out in. */
	layout: DOMRect;
	/** Set by whichever render function claims the pointer, each frame. */
	cursor: CursorType;
	/** Collapsed to the ruler alone: the rows are not drawn. */
	minimized: boolean;
	marquee: Marquee | null;
	/** Where the edge being dragged snapped this frame, in timeline pixels. */
	snapX: number | null;
	colors: typeof COLORS;
	/** Optional project timeline state supplied by the owning Engine. */
	timelineState?: () => TimelineState;
	/** Executes a timeline command through the owning Engine's history manager. */
	executeTimelineCommand?: (command: TimelineCommandInput) => TimelineCommandResult;
	/** A named marker currently being dragged, kept outside serialized state. */
	markerDrag: { id: string; frame: number } | null;
};

export function createTimelineSurface(): TimelineSurfaceState {
	return {
		canvas: null,
		ctx: null,
		pointer: null,
		layout: new DOMRect(),
		cursor: 'default',
		minimized: false,
		marquee: null,
		snapX: null,
		colors: COLORS,
		markerDrag: null,
	};
}

/**
 * The surface itself, on the world: the state is the trait's value, so
 * `world.get(TimelineSurface)` hands back the live object to write to.
 */
export const TimelineSurface = trait(() => createTimelineSurface());
