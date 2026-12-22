import { easeInOutCubic, easeOutCubic, lerp, sampleMotionSequence } from './motion';
import { describe, expect, it } from 'vitest';

describe('motion helpers', () => {
	it('clamps interpolation and provides standard easing curves', () => {
		expect(lerp(10, 20, -1)).toBe(10);
		expect(lerp(10, 20, 0.25)).toBe(12.5);
		expect(lerp(10, 20, 2)).toBe(20);
		expect(easeOutCubic(0)).toBe(0);
		expect(easeOutCubic(1)).toBe(1);
		expect(easeInOutCubic(0.5)).toBe(0.5);
	});

	it('samples a seek-safe sequence and applies segment easing', () => {
		const segments = [
			{ durationInFrames: 10 },
			{ durationInFrames: 20, easing: easeOutCubic },
		];
		expect(sampleMotionSequence(0, segments)).toMatchObject({ segmentIndex: 0, rawProgress: 0, progress: 0, done: false });
		expect(sampleMotionSequence(10, segments)).toMatchObject({ segmentIndex: 1, rawProgress: 0, progress: 0, done: false, elapsedFrames: 10 });
		expect(sampleMotionSequence(20, segments).segmentIndex).toBe(1);
		expect(sampleMotionSequence(30, segments)).toMatchObject({ segmentIndex: 1, rawProgress: 1, progress: 1, done: true });
		expect(sampleMotionSequence(10, []).done).toBe(true);
	});

	it('normalizes non-finite frames and zero-length segments deterministically', () => {
		const segments = [
			{ durationInFrames: 0 },
			{ durationInFrames: 5 },
			{ durationInFrames: Number.NaN },
			{ durationInFrames: 5 },
		];

		expect(sampleMotionSequence(Number.NaN, segments)).toMatchObject({
			segmentIndex: 1,
			rawProgress: 0,
			progress: 0,
			elapsedFrames: 0,
		});
		expect(sampleMotionSequence(Number.POSITIVE_INFINITY, segments)).toMatchObject({
			segmentIndex: 1,
			rawProgress: 0,
			progress: 0,
			elapsedFrames: 0,
		});
		expect(sampleMotionSequence(-100, segments).segmentIndex).toBe(1);
	});

	it('clamps custom easing output and handles all-zero durations', () => {
		expect(sampleMotionSequence(2, [{ durationInFrames: 4, easing: () => 2 }])).toMatchObject({
			rawProgress: 0.5,
			progress: 1,
		});
		expect(sampleMotionSequence(2, [{ durationInFrames: 4, easing: () => -1 }])).toMatchObject({
			rawProgress: 0.5,
			progress: 0,
		});
		expect(sampleMotionSequence(2, [{ durationInFrames: 0 }, { durationInFrames: -1 }])).toEqual({
			segmentIndex: 1,
			progress: 1,
			rawProgress: 1,
			done: true,
			elapsedFrames: 0,
		});
	});
});
