import { describe, expect, it } from 'vitest';

import { decisionOverrides, keptEdlEntries, proposeSilenceEdl } from './proposed-edl';

describe('proposeSilenceEdl', () => {
	it('turns source silence spans into clamped frame ranges', () => {
		const edl = proposeSilenceEdl({
			clipId: 'clip-a',
			startFrame: 30,
			endFrame: 150,
			fps: 30,
			sourceStartSeconds: 1,
			silences: [[2, 2.5]],
		});

		expect(edl.entries).toEqual([
			{ clipId: 'clip-a', startFrame: 30, endFrame: 60, decision: 'keep', reason: 'speech' },
			{ clipId: 'clip-a', startFrame: 60, endFrame: 75, decision: 'remove', reason: 'silence' },
			{ clipId: 'clip-a', startFrame: 75, endFrame: 150, decision: 'keep', reason: 'speech' },
		]);
	});

	it('merges overlaps and marks short pauses for review', () => {
		const edl = proposeSilenceEdl({
			clipId: 'clip-b',
			startFrame: 0,
			endFrame: 100,
			fps: 25,
			silences: [[1, 1.2], [1.15, 1.4]],
			minReviewSeconds: 0.5,
		});

		expect(edl.entries).toEqual([
			{ clipId: 'clip-b', startFrame: 0, endFrame: 25, decision: 'keep', reason: 'speech' },
			{ clipId: 'clip-b', startFrame: 25, endFrame: 35, decision: 'review', reason: 'silence' },
			{ clipId: 'clip-b', startFrame: 35, endFrame: 100, decision: 'keep', reason: 'speech' },
		]);
	});

	it('supports user overrides without mutating the proposal', () => {
		const edl = proposeSilenceEdl({ clipId: 'clip-c', startFrame: 0, endFrame: 60, fps: 30, silences: [[1, 1.5]] });
		const overrides = new Map([[1, 'keep' as const]]);

		expect(keptEdlEntries(edl, overrides).map((entry) => entry.decision)).toEqual(['keep', 'keep', 'keep']);
		expect(decisionOverrides(edl, overrides)).toEqual(['keep', 'keep', 'keep']);
		expect(edl.entries[1]?.decision).toBe('remove');
	});

	it('returns a review entry for invalid input', () => {
		const edl = proposeSilenceEdl({ clipId: '', startFrame: 10, endFrame: 10, fps: 30, silences: [] });
		expect(edl.entries).toEqual([{ clipId: '', startFrame: 10, endFrame: 10, decision: 'review', reason: 'invalid' }]);
	});
});
