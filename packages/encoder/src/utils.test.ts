/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Computed, Workarea, createRuntimeWorld, resolveWorldComposition } from '@orbital/runtime';
import { expect, it, vi } from 'vitest';

import { encodeRange, hasOwnTiming } from './utils';

vi.hoisted(() => vi.stubGlobal('DOMMatrix', class {}));

it.each([
	{ name: 'a range that starts later', workarea: { start: 150, end: 450 }, expected: { start: 150, end: 450 } },
	{ name: 'a range past half the scene', workarea: { start: 500, end: 600 }, expected: { start: 500, end: 600 } },
	{ name: 'a range from the start', workarea: { start: 0, end: 300 }, expected: { start: 0, end: 300 } },
	{ name: 'a range left open', workarea: { start: 150, end: 0 }, expected: { start: 150, end: 600 } },
	{ name: 'a range longer than the scene', workarea: { start: 150, end: 900 }, expected: { start: 150, end: 600 } },
	{ name: 'no range', workarea: null, expected: { start: 0, end: 600 } },
])('encodes $name in full', ({ workarea, expected }) => {
	const world = createRuntimeWorld('range');
	try {
		const scene = world.spawn(Computed({ width: 1920, height: 1080, duration: 600, end: 600 }));
		if (workarea) scene.add(Workarea(workarea));
		const ownTiming = hasOwnTiming(world, {});
		expect(ownTiming).toBe(false);
		expect(encodeRange(scene, resolveWorldComposition(world, scene), ownTiming)).toEqual(expected);
	} finally {
		world.destroy();
	}
});

it('keeps to the length of a composition the caller gave', () => {
	const world = createRuntimeWorld('range-own');
	try {
		const scene = world.spawn(Computed({ width: 1920, height: 1080, duration: 600, end: 600 }));
		const composition = { ...resolveWorldComposition(world, scene), durationInFrames: 90 };
		expect(hasOwnTiming(world, { composition })).toBe(true);
		expect(encodeRange(scene, composition, true)).toEqual({ start: 0, end: 90 });
	} finally {
		world.destroy();
	}
});
