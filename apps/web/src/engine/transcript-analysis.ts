import type { Transcript, TranscriptWord } from '@orbital/assets';

export type FillerMatch = {
	wordIndex: number;
	text: string;
	start: number;
	end: number;
	confidence: number;
};

export type RepeatedPhrase = {
	phrase: string;
	first: { startWord: number; endWord: number; start: number; end: number };
	second: { startWord: number; endWord: number; start: number; end: number };
	confidence: number;
};

export const DEFAULT_FILLER_WORDS = ['um', 'uh', 'uhm', 'er', 'ah', 'hmm'] as const;

function wordsOf(transcript: Transcript): TranscriptWord[] {
	return transcript.flatMap((segment) => segment.words);
}

function normalizeWord(text: string): string {
	return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
}

/** Finds exact filler-word candidates without mutating the source transcript. */
export function findFillerWords(
	transcript: Transcript,
	fillers: readonly string[] = DEFAULT_FILLER_WORDS,
): FillerMatch[] {
	const accepted = new Set(fillers.map(normalizeWord).filter(Boolean));
	return wordsOf(transcript).flatMap((word, wordIndex) => {
		const normalized = normalizeWord(word.text);
		return accepted.has(normalized)
			? [{ wordIndex, text: word.text, start: word.start, end: word.end, confidence: 1 }]
			: [];
	});
}

/**
 * Finds an exact phrase repeated immediately in a transcript. This is a
 * conservative candidate generator for retake review, not an automatic cut.
 */
export function findRepeatedPhrases(
	transcript: Transcript,
	options: { minWords?: number; maxWords?: number; maxGapWords?: number } = {},
): RepeatedPhrase[] {
	const words = wordsOf(transcript);
	const normalized = words.map((word) => normalizeWord(word.text));
	const minWords = Math.max(2, Math.floor(options.minWords ?? 4));
	const maxWords = Math.max(minWords, Math.floor(options.maxWords ?? 24));
	const maxGapWords = Math.max(0, Math.floor(options.maxGapWords ?? 1));
	const result: RepeatedPhrase[] = [];

	for (let first = 0; first + minWords * 2 <= words.length; first++) {
		for (let second = first + minWords; second <= Math.min(words.length - minWords, first + maxGapWords + maxWords); second++) {
			const gap = second - (first + minWords);
			if (gap > maxGapWords) break;
			let length = 0;
			while (
				length < maxWords &&
				first + length < second &&
				second + length < words.length &&
				normalized[first + length] !== '' &&
				normalized[first + length] === normalized[second + length]
			) length++;
			if (length < minWords) continue;

			const firstEnd = first + length - 1;
			const secondEnd = second + length - 1;
			result.push({
				phrase: words.slice(first, first + length).map((word) => word.text).join(' '),
				first: { startWord: first, endWord: firstEnd, start: words[first]!.start, end: words[firstEnd]!.end },
				second: { startWord: second, endWord: secondEnd, start: words[second]!.start, end: words[secondEnd]!.end },
				confidence: 1,
			});
			first = Math.max(first, secondEnd);
			break;
		}
	}
	return result;
}
