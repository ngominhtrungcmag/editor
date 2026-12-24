/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { Transcript, TranscriptWord } from '@orbital/assets';

/** A source-time range removed by a transcript edit. */
export type TranscriptCut = {
	start: number;
	end: number;
	words: TranscriptWord[];
};

export type TranscriptCutPlan = {
	cuts: TranscriptCut[];
	removedWords: TranscriptWord[];
	keptWords: TranscriptWord[];
};

/**
 * Stable identity for a word in a transcript. Transcription providers do not
 * attach ids, so the timed word itself is the identity used by the editor.
 */
export function transcriptWordKey(word: TranscriptWord): string {
	return `${word.start}:${word.end}:${word.text}`;
}

function validWord(word: TranscriptWord): boolean {
	return Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start;
}

/**
 * Turns deleted transcript words into source-time cuts. Consecutive deleted
 * words are coalesced, while retained words always keep a cut boundary. The
 * original transcript is never mutated, so a caller can keep it for undo.
 */
export function planTranscriptCuts(
	transcript: Transcript,
	deletedWords: readonly TranscriptWord[],
): TranscriptCutPlan {
	const deleted = new Set(deletedWords.filter(validWord).map(transcriptWordKey));
	const ordered = transcript.flatMap((segment) => segment.words).filter(validWord);
	const removedWords: TranscriptWord[] = [];
	const keptWords: TranscriptWord[] = [];
	const cuts: TranscriptCut[] = [];
	let previousRemovedIndex = -2;

	for (const [sourceIndex, word] of ordered.entries()) {
		if (!deleted.has(transcriptWordKey(word))) {
			keptWords.push(word);
			continue;
		}
		removedWords.push(word);
		const previous = cuts.at(-1);
		if (previous && sourceIndex === previousRemovedIndex + 1) {
			previous.end = Math.max(previous.end, word.end);
			previous.words.push(word);
		} else {
			cuts.push({ start: word.start, end: word.end, words: [word] });
		}
		previousRemovedIndex = sourceIndex;
	}

	return { cuts, removedWords, keptWords };
}
