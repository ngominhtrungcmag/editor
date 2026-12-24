/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Word order for lines that mix left-to-right and right-to-left scripts. The
// canvas orders the letters inside a word; words are drawn one at a time, so
// their order is ours to work out.

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;

/** Whether `text` reads right to left, going by its first letter. Null without letters. */
export function isRtl(text: string): boolean | null {
	const letter = text.match(/\p{L}/u);
	return letter && RTL.test(letter[0]);
}

export function hasRtl(text: string): boolean {
	return RTL.test(text);
}

/**
 * The left-to-right drawing order of a line's words, as indices into `words`.
 * Words without letters (spaces, numbers) join their neighbours when both
 * sides agree, and follow the paragraph otherwise.
 */
export function visualOrder(words: string[], paragraphRtl: boolean): number[] {
	const own = words.map(isRtl);
	const runs: { rtl: boolean; words: number[] }[] = [];

	for (let i = 0; i < words.length; i++) {
		let rtl = own[i];
		if (rtl === null) {
			const before = own.slice(0, i).findLast((d) => d !== null) ?? paragraphRtl;
			const after = own.slice(i + 1).find((d) => d !== null) ?? paragraphRtl;
			rtl = before === after ? before : paragraphRtl;
		}
		const run = runs[runs.length - 1];
		if (run && run.rtl === rtl) run.words.push(i);
		else runs.push({ rtl: rtl!, words: [i] });
	}

	if (paragraphRtl) runs.reverse();
	return runs.flatMap((run) => (run.rtl ? run.words.reverse() : run.words));
}
