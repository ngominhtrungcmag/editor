/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

import { afterEach, expect, it } from 'vitest';

import { ChildOf, Playback, Root, Scene } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { togglePlayback } from './playback';

import type { World } from 'koota';

const worlds: World[] = [];

afterEach(() => {
	for (const world of worlds.splice(0)) world.destroy();
});

it('stops another root scene when playback starts on a scene', () => {
	const world = createRuntimeWorld('exclusive-playback');
	worlds.push(world);
	const root = world.get(Root)!;
	const first = world.spawn(Scene, ChildOf(root), Playback({ playing: true }));
	const second = world.spawn(Scene, ChildOf(root), Playback);

	togglePlayback(world, second);

	expect(first.get(Playback)?.playing).toBe(false);
	expect(second.get(Playback)?.playing).toBe(true);
});

it('does not stop a scene when stage media starts', () => {
	const world = createRuntimeWorld('scene-and-stage-playback');
	worlds.push(world);
	const root = world.get(Root)!;
	const stageMedia = world.spawn(Playback);
	const scene = world.spawn(Scene, ChildOf(root), Playback({ playing: true }));

	togglePlayback(world, stageMedia);

	expect(scene.get(Playback)?.playing).toBe(true);
	expect(stageMedia.get(Playback)?.playing).toBe(true);
});
