/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { AudioDecoderHandle, AudioEngine, AudioPlayback, ChildOf, Computed, Playback, Time } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { playbackSystem } from './playback';

import type { AudioDecoder } from '../media/audio';

it('reschedules nested audio after the preview and audio clocks diverge', () => {
	const world = createRuntimeWorld('preview');
	try {
		const context = { currentTime: 10, state: 'running' };
		world.set(AudioEngine, { context: context as AudioContext });
		const scene = world.spawn(Playback({ playing: true }), Computed({ duration: 300 }));
		const clip = world.spawn(ChildOf(scene));
		const reset = vi.fn();
		world.spawn(ChildOf(clip), AudioDecoderHandle).set(AudioDecoderHandle, { reset } as unknown as AudioDecoder);

		world.set(Time, { delta: 16 });
		playbackSystem(world);
		context.currentTime = 10.016;
		playbackSystem(world);
		expect(reset).not.toHaveBeenCalled();

		world.set(Time, { delta: 1000 });
		playbackSystem(world);

		expect(scene.get(Playback)?.playing).toBe(true);
		expect(scene.get(AudioPlayback)).toMatchObject({
			contextOffsetInSeconds: 10.016,
			timelineOffsetInSeconds: 1.032,
		});
		expect(reset).toHaveBeenCalledTimes(1);
	} finally {
		world.destroy();
	}
});
