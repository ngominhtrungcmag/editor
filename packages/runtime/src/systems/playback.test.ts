/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { AssetId, Audio, AudioBusHandle, AudioDecoderHandle, AudioEngine, AudioPlayback, ChildOf, Computed, FramePromises, Geometry, Group, Library, Mode, Playback, Root, Soloed, Time } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { store } from '../world/store';
import { playbackSystem, resolveAudioBus } from './playback';

import { AudioDecoder } from '../media/audio';
import type { AssetLibrary } from '@orbital/assets';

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

it('schedules the first offline audio frame when a decoder initializes on that frame', async () => {
	const world = createRuntimeWorld('offline');
	const ready = Promise.withResolvers<void>();
	const init = vi.spyOn(AudioDecoder.prototype, 'init').mockImplementation(async function(this: AudioDecoder) {
		await ready.promise;
		this.ready = true;
	});
	const play = vi.spyOn(AudioDecoder.prototype, 'playTo').mockResolvedValue();
	try {
		world.set(Mode, { value: 'offline-audio' });
		world.set(FramePromises, { list: [] });
		world.set(AudioEngine, { context: {
			currentTime: 0,
			createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
		} as unknown as OfflineAudioContext });
		world.set(Library, {
			get: () => ({ id: 'tone', type: 'AUDIO', duration: 1, sampleRate: 48000, channels: 1 }),
		} as unknown as AssetLibrary);
		const scene = world.spawn(Geometry, ChildOf(world.get(Root)!), Playback({ playing: true }), Computed({ duration: 30 }));
		world.spawn(Geometry, Audio, ChildOf(scene), Computed({ start: 0, end: 30 }), AssetId({ value: 'tone' }));

		playbackSystem(world);
		expect(init).toHaveBeenCalledOnce();
		expect(play).not.toHaveBeenCalled();
		ready.resolve();
		await Promise.all(world.get(FramePromises)!.list!);
		expect(play).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
			relativeFrom: 0,
			currentTime: 0,
			relativeDelay: 0,
		}));
	} finally {
		init.mockRestore();
		play.mockRestore();
		world.destroy();
	}
});

it('lets scheduled audio finish when a clip ends offline', () => {
	const world = createRuntimeWorld('offline');
	try {
		world.set(Mode, { value: 'offline-audio' });
		world.set(AudioEngine, { context: {
			currentTime: 0,
			createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
		} as unknown as OfflineAudioContext });
		world.set(Library, {
			get: () => ({ id: 'tone', type: 'AUDIO', duration: 1, sampleRate: 48000, channels: 1 }),
		} as unknown as AssetLibrary);
		const scene = world.spawn(Geometry, ChildOf(world.get(Root)!), Playback({ playing: true }), Computed({ duration: 60 }));
		const clip = world.spawn(Geometry, Audio, ChildOf(scene), Computed({ start: 0, end: 30 }), AssetId({ value: 'tone' }), AudioDecoderHandle);
		const decoder = { assetId: 'tone', ready: true, release: vi.fn(), reset: vi.fn(), playTo: vi.fn() };
		clip.set(AudioDecoderHandle, decoder as unknown as AudioDecoder);

		store(world, Computed).localTime[scene.id()] = 40;
		store(world, Computed).visibility[clip.id()] = 0;
		playbackSystem(world);

		expect(decoder.release).toHaveBeenCalled();
		expect(decoder.reset).not.toHaveBeenCalled();
	} finally {
		world.destroy();
	}
});

it('warms realtime audio up before its clip and resets it once the playhead leaves', () => {
	const world = createRuntimeWorld('preview');
	const init = vi.spyOn(AudioDecoder.prototype, 'init').mockResolvedValue();
	const reset = vi.spyOn(AudioDecoder.prototype, 'reset');
	try {
		world.set(Mode, { value: 'realtime' });
		world.set(AudioEngine, { context: {
			currentTime: 0,
			createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
		} as unknown as AudioContext });
		world.set(Library, {
			get: () => ({ id: 'sfx', type: 'AUDIO', duration: 1, sampleRate: 48000, channels: 1 }),
		} as unknown as AssetLibrary);
		const scene = world.spawn(Geometry, ChildOf(world.get(Root)!), Playback, Computed({ duration: 300 }));
		world.spawn(Geometry, Audio, ChildOf(scene), Computed({ start: 10, end: 30 }), AssetId({ value: 'sfx' }));

		// Frame 0 is within the warmup window of a clip starting at frame 10.
		playbackSystem(world);
		expect(init).toHaveBeenCalledOnce();

		store(world, Computed).localTime[scene.id()] = 100;
		reset.mockClear();
		playbackSystem(world);
		expect(reset).toHaveBeenCalled();
	} finally {
		init.mockRestore();
		reset.mockRestore();
		world.destroy();
	}
});

it('keeps clips inside a soloed group audible and silences the rest', () => {
	const world = createRuntimeWorld('solo-group');
	try {
		world.set(AudioEngine, { context: {
			createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }),
		} as unknown as AudioContext });
		const scene = world.spawn(Geometry, ChildOf(world.get(Root)!), Computed);
		const sfx = world.spawn(Group, Soloed, ChildOf(scene), Computed);
		const clip = world.spawn(Geometry, ChildOf(sfx), Computed);
		const voice = world.spawn(Geometry, ChildOf(scene), Computed);
		resolveAudioBus(world, clip);
		resolveAudioBus(world, voice);

		playbackSystem(world);
		const gain = (entity: typeof clip) => entity.get(AudioBusHandle)!.getGain().gain.value;
		expect([scene, sfx, clip, voice].map(gain)).toEqual([1, 1, 1, 0]);
	} finally {
		world.destroy();
	}
});
