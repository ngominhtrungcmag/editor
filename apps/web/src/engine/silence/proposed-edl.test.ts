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

	it('clamps silence outside the clip and keeps the whole clip when no valid silence remains', () => {
		const clamped = proposeSilenceEdl({ clipId: 'clip-d', startFrame: 10, endFrame: 40, fps: 10, silences: [[-5, 1], [5, 9]] });
		expect(clamped.entries).toEqual([
			{ clipId: 'clip-d', startFrame: 10, endFrame: 20, decision: 'remove', reason: 'silence' },
			{ clipId: 'clip-d', startFrame: 20, endFrame: 40, decision: 'keep', reason: 'speech' },
		]);
		const empty = proposeSilenceEdl({ clipId: 'clip-e', startFrame: 0, endFrame: 20, fps: 30, silences: [[1, 1]] });
		expect(empty.entries).toEqual([{ clipId: 'clip-e', startFrame: 0, endFrame: 20, decision: 'keep', reason: 'speech' }]);
	});

	it('returns only entries explicitly overridden to keep', () => {
		const edl = proposeSilenceEdl({ clipId: 'clip-f', startFrame: 0, endFrame: 60, fps: 30, silences: [[1, 1.5]] });
		expect(keptEdlEntries(edl, new Map([[0, 'remove'], [1, 'keep']])).map((entry) => entry.startFrame)).toEqual([30, 45]);
	});
});
