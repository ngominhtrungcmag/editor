/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { clamp } from '../math/common';

/** Pure easing function used by custom surfaces and procedural blocks. */
export type MotionEasing = (progress: number) => number;

export type MotionSegment = {
	durationInFrames: number;
	easing?: MotionEasing;
};

export type MotionSample = {
	segmentIndex: number;
	/** Progress after the segment easing has been applied. */
	progress: number;
	/** Progress before easing is applied. */
	rawProgress: number;
	/** True once the final segment has completed. */
	done: boolean;
	elapsedFrames: number;
};

export const linear: MotionEasing = (progress) => clamp(progress, 0, 1);
export const easeInCubic: MotionEasing = (progress) => {
	const value = clamp(progress, 0, 1);
	return value * value * value;
};
export const easeOutCubic: MotionEasing = (progress) => {
	const value = 1 - clamp(progress, 0, 1);
	return 1 - value * value * value;
};
export const easeInOutCubic: MotionEasing = (progress) => {
	const value = clamp(progress, 0, 1);
	return value < 0.5
		? 4 * value * value * value
		: 1 - ((-2 * value + 2) ** 3) / 2;
};

/** Interpolates two numbers with a clamped normalized progress value. */
export function lerp(from: number, to: number, progress: number): number {
	return from + (to - from) * clamp(progress, 0, 1);
}

/**
 * Samples a frame in a sequence of motion segments without mutable playback
 * state. This makes custom motion seek-safe and reproducible during export.
 */
export function sampleMotionSequence(frame: number, segments: readonly MotionSegment[]): MotionSample {
	if (segments.length === 0) {
		return { segmentIndex: -1, progress: 1, rawProgress: 1, done: true, elapsedFrames: 0 };
	}

	const targetFrame = Math.max(0, Number.isFinite(frame) ? frame : 0);
	let elapsedFrames = 0;
	let lastIndex = -1;

	for (let index = 0; index < segments.length; index++) {
		const segment = segments[index]!;
		const duration = Math.max(0, Number.isFinite(segment.durationInFrames) ? segment.durationInFrames : 0);
		lastIndex = index;
		if (duration === 0) continue;

		const rawProgress = clamp((targetFrame - elapsedFrames) / duration, 0, 1);
		if (targetFrame < elapsedFrames + duration || index === segments.length - 1) {
			const easing = segment.easing ?? linear;
			return {
				segmentIndex: index,
				progress: clamp(easing(rawProgress), 0, 1),
				rawProgress,
				done: index === segments.length - 1 && rawProgress >= 1,
				elapsedFrames,
			};
		}
		elapsedFrames += duration;
	}

	return { segmentIndex: lastIndex, progress: 1, rawProgress: 1, done: true, elapsedFrames };
}
