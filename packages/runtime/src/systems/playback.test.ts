/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { applyFrameClockToWorld } from '../clock/frame-clock';
import { awaitWorldReadiness } from '../readiness/barrier';
import { AssetId, Audio, AudioBusHandle, AudioDecoderHandle, AudioEngine, AudioPlayback, ChildOf, Computed, FramePromises, FrameRate, Geometry, Group, Library, Mode, Playback, Root, Silent, Soloed, Time } from '../traits';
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

it.each([
	{ mode: 'offline-audio', subframes: 1, firstFrameCalls: 1 },
	{ mode: 'offline-video', subframes: 1, firstFrameCalls: 1 },
	{ mode: 'offline-video', subframes: 4, firstFrameCalls: 1 },
	{ mode: 'realtime', subframes: 1, firstFrameCalls: 0 },
] as const)('$mode schedules audio once per eligible frame ($subframes render samples)', async ({ mode, subframes, firstFrameCalls }) => {
	const world = createRuntimeWorld('offline');
	const ready = Promise.withResolvers<void>();
	const init = vi.spyOn(AudioDecoder.prototype, 'init').mockImplementation(async function(this: AudioDecoder) {
		await ready.promise;
		this.ready = true;
	});
	const firstPlay = Promise.withResolvers<void>();
	const play = vi.spyOn(AudioDecoder.prototype, 'playTo').mockResolvedValue().mockReturnValueOnce(firstPlay.promise);
	try {
		world.set(Mode, { value: mode });
		const stride = subframes === 1 ? 1 : subframes * 2; // Motion blur renders a half-open shutter.
		world.set(FrameRate, { value: 30 * stride });
		if (mode !== 'realtime') world.set(FramePromises, { list: [] });
		world.set(AudioEngine, { context: {
			currentTime: 0,
			createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
		} as unknown as OfflineAudioContext });
		world.set(Library, {
			get: () => ({ id: 'tone', type: 'AUDIO', duration: 1, sampleRate: 48000, channels: 1 }),
		} as unknown as AssetLibrary);
		const scene = world.spawn(Geometry, ChildOf(world.get(Root)!), Playback({ playing: true }), Computed({ duration: 30 * stride }));
		world.spawn(Geometry, Audio, ChildOf(scene), Computed({ start: 0, end: 30 * stride }), AssetId({ value: 'tone' }));
		const workareaStart = 15 * stride;
		scene.add(AudioPlayback({ timelineOffsetInSeconds: 0.5 }));
		applyFrameClockToWorld(world, scene.id(), 0, workareaStart);
		world.set(Time, { delta: 0 }); // Hold the realtime playhead on the sampled frame.

		playbackSystem(world);
		expect(init).toHaveBeenCalledOnce();
		expect(play).not.toHaveBeenCalled();
		let frameReady = false;
		const frame = awaitWorldReadiness(world).then(() => { frameReady = true; });
		ready.resolve();
		await new Promise<void>(resolve => setImmediate(resolve));
		expect(play).toHaveBeenCalledTimes(firstFrameCalls);
		if (firstFrameCalls) {
			expect(frameReady).toBe(false);
			expect(play).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
				relativeFrom: 0.5,
				currentTime: 0.5,
				relativeDelay: -0.5,
			}));
		}
		firstPlay.resolve();
		await frame;

		// As in the encoder, silent motion-blur subframes must not enqueue audio.
		if (subframes > 1) {
			world.add(Silent);
			for (let subframe = 1; subframe < subframes; subframe++) {
				applyFrameClockToWorld(world, scene.id(), subframe, workareaStart);
				playbackSystem(world);
			}
			world.remove(Silent);
		}
		expect(play).toHaveBeenCalledTimes(firstFrameCalls);
		expect(world.get(FramePromises)?.list).toEqual(mode === 'realtime' ? null : []);

		applyFrameClockToWorld(world, scene.id(), stride, workareaStart);
		world.set(Time, { delta: 0 });
		playbackSystem(world);
		expect(init).toHaveBeenCalledOnce();
		expect(play).toHaveBeenCalledTimes(firstFrameCalls + 1);
		expect(play).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
			relativeFrom: 16 / 30,
			currentTime: 16 / 30,
			relativeDelay: -0.5,
		}));
		await awaitWorldReadiness(world);
	} finally {
		firstPlay.resolve();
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
