import { describe, expect, it } from 'vitest';
import { findFillerWords, findRepeatedPhrases } from './transcript-analysis';

const word = (text: string, start: number, end: number) => ({ text, start, end });

describe('transcript analysis', () => {
	it('finds configurable filler words with source timing', () => {
		const transcript = [{ text: 'Um this is useful', words: [word('Um,', 0, .2), word('this', .3, .5), word('is', .5, .6), word('useful', .6, 1)] }];
		expect(findFillerWords(transcript)).toEqual([{ wordIndex: 0, text: 'Um,', start: 0, end: .2, confidence: 1 }]);
		expect(findFillerWords(transcript, ['this'])).toHaveLength(1);
	});

	it('finds an immediate repeated phrase as a retake candidate', () => {
		const transcript = [{
			text: 'Welcome to the show welcome to the show',
			words: [word('Welcome', 0, .2), word('to', .2, .3), word('the', .3, .4), word('show', .4, .6), word('welcome', 1, 1.2), word('to', 1.2, 1.3), word('the', 1.3, 1.4), word('show', 1.4, 1.6)],
		}];
		const [match] = findRepeatedPhrases(transcript, { minWords: 4, maxGapWords: 0 });
		expect(match).toMatchObject({ phrase: 'Welcome to the show', confidence: 1, first: { start: 0, end: .6 }, second: { start: 1, end: 1.6 } });
	});

	it('does not flag short or non-contiguous phrases by default', () => {
		const transcript = [{ text: 'go go', words: [word('go', 0, .1), word('go', .5, .6)] }];
		expect(findRepeatedPhrases(transcript)).toEqual([]);
	});

	it('normalizes punctuation and supports a custom filler list', () => {
		const transcript = [{ text: 'Like, okay', words: [word('Like,', 0, .2), word('okay', .2, .4)] }];
		expect(findFillerWords(transcript, ['like'])).toEqual([{ wordIndex: 0, text: 'Like,', start: 0, end: .2, confidence: 1 }]);
	});

	it('finds a repeated phrase separated by an allowed gap', () => {
		const words = ['we', 'will', 'edit', 'today', 'briefly', 'we', 'will', 'edit', 'today'].map((text, index) => word(text, index, index + .5));
		const [match] = findRepeatedPhrases([{ text: words.map((item) => item.text).join(' '), words }], { minWords: 4, maxGapWords: 1 });
		expect(match).toMatchObject({ phrase: 'we will edit today', first: { startWord: 0, endWord: 3 }, second: { startWord: 5, endWord: 8 } });
	});
});
