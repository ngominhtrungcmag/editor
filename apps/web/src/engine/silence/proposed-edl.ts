/**
 * A reviewable edit decision list for silence removal.
 *
 * This module deliberately has no Koota or document-editor dependency. A
 * detector can produce a proposal, a UI can let a user accept or override
 * individual entries, and the timeline editor can apply the accepted ranges
 * in one history transaction.
 */

import type { Span } from './detect';

export const PROPOSED_EDL_VERSION = 1 as const;

export type EdlDecision = 'keep' | 'remove' | 'review';

export type ProposedEdlEntry = {
	/** Stable identity for the source clip, supplied by the caller. */
	clipId: string;
	/** Source range in integer frames, half-open. */
	startFrame: number;
	endFrame: number;
	decision: EdlDecision;
	/** Why the detector produced this decision. */
	reason: 'speech' | 'silence' | 'empty' | 'invalid';
};

export type ProposedEdl = {
	version: typeof PROPOSED_EDL_VERSION;
	fps: number;
	entries: ProposedEdlEntry[];
};

export type SilenceEdlInput = {
	clipId: string;
	startFrame: number;
	endFrame: number;
	fps: number;
	/** Source timestamp represented by the first frame of the clip. */
	sourceStartSeconds?: number;
	/** Silence spans in source seconds, as returned by silence detection. */
	silences: readonly Span[];
	/** Silences at or below this duration are kept for natural pacing. */
	minReviewSeconds?: number;
};

const finitePositive = (value: number): boolean => Number.isFinite(value) && value > 0;

/**
 * Converts detector spans into a half-open, reviewable EDL.
 *
 * Ranges are clamped to the clip and rounded at the boundary, so applying a
 * proposal can never cut a partial frame. Overlapping or adjacent silence
 * spans are coalesced before decisions are emitted.
 */
export function proposeSilenceEdl(input: SilenceEdlInput): ProposedEdl {
	const { clipId, startFrame, endFrame, fps, silences } = input;
	if (!clipId.trim() || !Number.isInteger(startFrame) || !Number.isInteger(endFrame) || endFrame <= startFrame || !finitePositive(fps)) {
		return {
			version: PROPOSED_EDL_VERSION,
			fps,
			entries: [{ clipId, startFrame, endFrame, decision: 'review', reason: 'invalid' }],
		};
	}

	const minReviewSeconds = Math.max(0, input.minReviewSeconds ?? 0);
	const sourceStartSeconds = input.sourceStartSeconds ?? 0;
	const spans = silences
		.filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to) && to > from)
		.map(([from, to]) => {
			const start = Math.max(startFrame, Math.min(endFrame, Math.round((from - sourceStartSeconds) * fps) + startFrame));
			const end = Math.max(startFrame, Math.min(endFrame, Math.round((to - sourceStartSeconds) * fps) + startFrame));
			return [start, end] as const;
		})
		.filter(([from, to]) => to > from)
		.sort(([a], [b]) => a - b);

	const merged: Array<[number, number]> = [];
	for (const [from, to] of spans) {
		const previous = merged[merged.length - 1];
		if (previous && from <= previous[1]) previous[1] = Math.max(previous[1], to);
		else merged.push([from, to]);
	}

	const entries: ProposedEdlEntry[] = [];
	let cursor = startFrame;
	for (const [from, to] of merged) {
		if (from > cursor) entries.push({ clipId, startFrame: cursor, endFrame: from, decision: 'keep', reason: 'speech' });
		const seconds = (to - from) / fps;
		entries.push({
			clipId,
			startFrame: from,
			endFrame: to,
			decision: seconds <= minReviewSeconds ? 'review' : 'remove',
			reason: 'silence',
		});
		cursor = to;
	}
	if (cursor < endFrame) entries.push({ clipId, startFrame: cursor, endFrame, decision: 'keep', reason: 'speech' });
	if (entries.length === 0) entries.push({ clipId, startFrame, endFrame, decision: 'keep', reason: 'empty' });

	return { version: PROPOSED_EDL_VERSION, fps, entries };
}

/** Returns the ranges that a user-approved proposal will retain. */
export function keptEdlEntries(edl: ProposedEdl, decisions: ReadonlyMap<number, EdlDecision> = new Map()): ProposedEdlEntry[] {
	return edl.entries
		.map((entry, index) => ({ ...entry, decision: decisions.get(index) ?? entry.decision }))
		.filter((entry) => entry.decision === 'keep');
}

/** Returns a serializable decision map for the UI or agent handoff. */
export function decisionOverrides(edl: ProposedEdl, decisions: ReadonlyMap<number, EdlDecision> = new Map()): EdlDecision[] {
	return edl.entries.map((entry, index) => decisions.get(index) ?? entry.decision);
}
