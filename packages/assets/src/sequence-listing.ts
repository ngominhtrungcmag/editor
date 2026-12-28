/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const FRAME_NAME = /^(.*?)(\d+)\.(png|jpe?g|webp|gif|avif|bmp)$/i;

/** Numbered images sharing one prefix and extension, with no unrelated visible files. */
export function isSequenceListing(names: string[]): boolean {
	const files = names.filter((name) => !name.startsWith('.'));
	if (files.length < 2) return false;
	let prefix: string | undefined;
	let extension: string | undefined;
	for (const name of files) {
		const match = FRAME_NAME.exec(name);
		if (!match) return false;
		const [, stem, , ext] = match;
		if (prefix === undefined) {
			prefix = stem;
			extension = ext!.toLowerCase();
		} else if (stem !== prefix || ext!.toLowerCase() !== extension) {
			return false;
		}
	}
	return true;
}
