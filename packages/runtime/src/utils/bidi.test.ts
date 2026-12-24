/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { isRtl, visualOrder } from './bidi';
import { revealChars } from './text-motion';

const order = (words: string[], rtl: boolean) => visualOrder(words, rtl).map((i) => words[i]);

it('takes the direction from the first letter', () => {
	expect(isRtl('123 مرحبا world')).toBe(true);
	expect(isRtl('Hello مرحبا')).toBe(false);
	expect(isRtl('12 !')).toBeNull();
});

it('keeps an English sentence in order around an Arabic phrase', () => {
	expect(order(['Say', ' ', 'مرحبا', ' ', 'بالعالم', ' ', 'now'], false))
		.toEqual(['Say', ' ', 'بالعالم', ' ', 'مرحبا', ' ', 'now']);
});

it('keeps an English phrase readable inside an Arabic sentence', () => {
	expect(order(['مرحبا', ' ', 'Orbital', ' ', 'Studio', ' ', 'اليوم'], true))
		.toEqual(['اليوم', ' ', 'Orbital', ' ', 'Studio', ' ', 'مرحبا']);
});

it('reveals whole characters, never half of an emoji or an accent', () => {
	expect(revealChars('👨‍👩‍👧é', 0.5)).toBe('👨‍👩‍👧');
	expect(revealChars('abcd', 0.5)).toBe('ab');
});
