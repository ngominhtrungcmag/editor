/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';

vi.mock('@orbital/runtime', () => ({}));
vi.mock('somoto', () => ({ toast: vi.fn() }));
vi.mock('./editor', () => ({ getDocumentEditor: vi.fn() }));

import { replaceGroup } from './caption-edit';

const word = (text: string, start: number, end: number) => ({ text, start, end });
const hello = word('hello', 0, 1);
const big = word('big', 1, 2);
const world = word('world.', 2, 4);
const transcript = [{ text: 'hello big world.', words: [hello, big, world] }, { text: 'bye', words: [word('bye', 5, 6)] }];

it('replaces only the words on screen and keeps the rest of the segment', () => {
	expect(replaceGroup(transcript, [big], 'small')).toEqual([
		{ text: 'hello small world.', words: [hello, word('small', 1, 2), world] },
		transcript[1],
	]);
});

it('keeps timings when the word count holds, and spreads them when it does not', () => {
	expect(replaceGroup(transcript, [big, world], 'small moon.')![0]!.words).toEqual([hello, word('small', 1, 2), word('moon.', 2, 4)]);
	expect(replaceGroup(transcript, [big, world], 'a b c')![0]!.words).toEqual([hello, word('a', 1, 2), word('b', 2, 3), word('c', 3, 4)]);
});

it('returns null when the transcript no longer holds the words', () => {
	expect(replaceGroup(transcript, [word('gone', 1, 2)], 'x')).toBeNull();
});
