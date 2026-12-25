import { describe, expect, it } from 'vitest';

import { planTranscriptCuts, transcriptWordKey } from './transcript-edit';

const word = (text: string, start: number, end: number) => ({ text, start, end });

describe('transcript edit plan', () => {
	it('coalesces consecutive deleted words into one source cut', () => {
		const hello = word('hello', 0, 0.4);
		const there = word('there', 0.45, 0.8);
		const friend = word('friend', 1.2, 1.6);
		const plan = planTranscriptCuts(
			[{ text: 'hello there friend', words: [hello, there, friend] }],
			[hello, there],
		);

		expect(plan.cuts).toEqual([{ start: 0, end: 0.8, words: [hello, there] }]);
		expect(plan.keptWords).toEqual([friend]);
	});

	it('keeps separate cuts around a retained word', () => {
		const words = [word('one', 0, 0.2), word('keep', 0.5, 0.8), word('three', 1, 1.3)];
		const plan = planTranscriptCuts([{ text: 'one keep three', words }], [words[0]!, words[2]!]);

		expect(plan.cuts.map(({ start, end }) => [start, end])).toEqual([[0, 0.2], [1, 1.3]]);
		expect(plan.removedWords).toEqual([words[0], words[2]]);
	});

	it('uses timed word identity and ignores invalid deletion input', () => {
		const source = word('same', 2, 2.5);
		const plan = planTranscriptCuts(
			[{ text: 'same', words: [source] }],
			[{ text: 'same', start: 2, end: 2.5 }, { text: 'bad', start: 1, end: 1 }],
		);

		expect(transcriptWordKey(source)).toBe('2:2.5:same');
		expect(plan.cuts).toHaveLength(1);
	});

	it('accepts deletion words from later transcript segments and preserves source order', () => {
		const first = word('first', 0, .2);
		const second = word('second', 1, 1.2);
		const third = word('third', 2, 2.2);
		const plan = planTranscriptCuts([{ text: 'first', words: [first] }, { text: 'second third', words: [second, third] }], [third]);
		expect(plan.cuts).toEqual([{ start: 2, end: 2.2, words: [third] }]);
		expect(plan.keptWords).toEqual([first, second]);
	});

	it('does not let an invalid transcript word create a cut', () => {
		const invalid = word('bad', 1, 1);
		const valid = word('good', 2, 2.5);
		const plan = planTranscriptCuts([{ text: 'bad good', words: [invalid, valid] }], [invalid, valid]);
		expect(plan.cuts).toEqual([{ start: 2, end: 2.5, words: [valid] }]);
	});
});
