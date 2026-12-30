/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/// <reference types="node" />

import { readFile } from 'node:fs/promises';
import { EncodedPacketSink, Input, InputAudioTrack, InputVideoTrack } from 'mediabunny';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearAudioTrackCache, getAudioTrack } from './audio';
import { setPreviewCacheResources } from './cache-budget';
import { clearVideoTrackCache, getVideoTrack, VideoBuffer } from './video';
import { clearKeyframeIndexCache, getKeyframeIndex } from './keyframe-index';

import type { VideoAsset } from '@orbital/assets';

function mediaAsset(id: string, file = new File([], 'clip.mp4')): VideoAsset {
	return {
		id, path: file.name, source: file.name, createdAt: '', mimeType: 'video/mp4',
		type: 'VIDEO', duration: 1, width: 16, height: 16, frameRate: 1, bitRate: 0,
		handle: { getFile: async () => file, getOriginal: async () => file },
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	clearAudioTrackCache();
	clearVideoTrackCache();
	clearKeyframeIndexCache();
});

it('closes a decoder output even when the preview cache throws', async () => {
	vi.spyOn(EncodedPacketSink.prototype, 'getFirstKeyPacket').mockResolvedValue(null);
	vi.stubGlobal('OffscreenCanvas', class { getContext() { return {}; } });
	vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });
	vi.spyOn(Input.prototype, 'getPrimaryVideoTrack').mockImplementation(async function (this: Input) {
		return Object.assign(Object.create(InputVideoTrack.prototype), {
			input: this, getDecoderConfig: async () => ({}), getFirstTimestamp: async () => 0,
		});
	});
	vi.spyOn(InputVideoTrack.prototype, 'rotation', 'get').mockReturnValue(0);
	const buffer = new VideoBuffer(mediaAsset('draw-error'));
	try {
		await buffer.initialized;
		expect(buffer.errored).toBe(false);
		vi.spyOn(buffer.cache, 'insert').mockImplementation(() => { throw new Error('draw failed'); });
		const frame = { timestamp: 0, close: vi.fn() } as unknown as VideoFrame;
		expect(() => buffer.queue['handleOutput'](frame)).toThrow('draw failed');
		expect(frame.close).toHaveBeenCalledOnce();
	} finally {
		buffer.dispose();
	}
});

it('recopies preview pixels only when the drawn frame changes or its atlas is rebuilt', async () => {
	vi.spyOn(EncodedPacketSink.prototype, 'getFirstKeyPacket').mockResolvedValue(null);
	const drawImage = vi.fn();
	vi.stubGlobal('OffscreenCanvas', class {
		constructor(public width: number, public height: number) {}
		getContext() { return { drawImage }; }
	});
	vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });
	vi.spyOn(Input.prototype, 'getPrimaryVideoTrack').mockImplementation(async function (this: Input) {
		return Object.assign(Object.create(InputVideoTrack.prototype), {
			input: this, getDecoderConfig: async () => ({}), getFirstTimestamp: async () => 0,
		});
	});
	vi.spyOn(InputVideoTrack.prototype, 'rotation', 'get').mockReturnValue(0);
	const buffer = new VideoBuffer(mediaAsset('preview-copy'));
	try {
		await buffer.initialized;
		buffer.seekTo(0, 1);
		vi.spyOn(buffer.cache, 'insert').mockImplementation(() => {});
		vi.spyOn(buffer.cache, 'findNearest').mockReturnValue(0);
		const tile = { x: 0, y: 0, width: 16, height: 16, revision: 1 };
		vi.spyOn(buffer.cache, 'findTile').mockReturnValue(tile);
		const frame = { timestamp: 0, close() {} } as unknown as VideoFrame;
		const render = () => { buffer.queue['handleOutput'](frame); return buffer.toBitmap(); };
		expect(render()).not.toBeNull();
		const initialRevision = buffer.getBitmapRevision();
		render();
		expect(drawImage).toHaveBeenCalledTimes(1);
		expect(buffer.getBitmapRevision()).toBe(initialRevision);
		// The same rounded frame index can be decoded again after eviction.
		tile.revision = 2;
		render();
		expect(buffer.getBitmapRevision()).toBe(initialRevision + 1);
		buffer.idle();
		tile.revision = 3;
		render();
		expect(buffer.getBitmapRevision()).toBe(initialRevision + 2);
	} finally {
		buffer.dispose();
	}
});

it('refills the exact paused video frame after its reservation is downsized before first output', async () => {
	vi.spyOn(EncodedPacketSink.prototype, 'getFirstKeyPacket').mockResolvedValue(null);
	vi.stubGlobal('OffscreenCanvas', class {
		constructor(public width: number, public height: number) {}
		getContext() { return {}; }
	});
	vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: true }) });
	vi.spyOn(Input.prototype, 'getPrimaryVideoTrack').mockImplementation(async function (this: Input) {
		return Object.assign(Object.create(InputVideoTrack.prototype), {
			input: this, getDecoderConfig: async () => ({}), getFirstTimestamp: async () => 0,
		});
	});
	vi.spyOn(InputVideoTrack.prototype, 'rotation', 'get').mockReturnValue(0);
	const buffer = new VideoBuffer({ ...mediaAsset('pressure-refill'), width: 3840, height: 2160, frameRate: 30, duration: 5 });
	try {
		await buffer.initialized;
		const testBuffer = buffer as unknown as { fillCache(range: [number, number]): Promise<void> };
		const fill = vi.spyOn(testBuffer, 'fillCache').mockResolvedValue(undefined);
		buffer.seekTo(30, 30);
		await buffer['seekDrain'];
		setPreviewCacheResources(24 * 1024 ** 3, false, 4);
		await Promise.resolve();
		await buffer['seekDrain'];
		expect(fill).toHaveBeenCalledTimes(2);
		expect(fill.mock.calls[1]?.[0][0]).toBe(30);
	} finally {
		buffer.dispose();
		setPreviewCacheResources(null, false);
	}
});

describe.each([
	{ name: 'audio', getTrack: getAudioTrack, clear: clearAudioTrackCache, method: 'getPrimaryAudioTrack', track: InputAudioTrack },
	{ name: 'video', getTrack: getVideoTrack, clear: clearVideoTrackCache, method: 'getPrimaryVideoTrack', track: InputVideoTrack },
] as const)('$name track cache', ({ getTrack, clear, method, track }) => {
	function mockTrack() {
		return vi.spyOn(Input.prototype, method).mockImplementation(async function (this: Input) {
			return Object.assign(Object.create(track.prototype), { input: this });
		});
	}

	it('shares a live handle and reads a replacement with the same ID', async () => {
		const lookup = mockTrack();
		const dispose = vi.spyOn(Input.prototype, 'dispose');
		const asset = mediaAsset('clip');
		const first = getTrack(asset);
		expect(getTrack({ ...asset, id: 'alias' })).toBe(first);
		const replacement = mediaAsset(asset.id);
		const second = getTrack(replacement);
		expect(await first).toBeInstanceOf(track);
		expect(await second).toBeInstanceOf(track);
		expect(await second).not.toBe(await first);
		expect(lookup).toHaveBeenCalledTimes(2);
		expect(dispose).not.toHaveBeenCalled();
	});

	it('disposes an input with no track and caches the null result until reset', async () => {
		const lookup = mockTrack().mockResolvedValueOnce(null);
		const dispose = vi.spyOn(Input.prototype, 'dispose');
		const asset = mediaAsset('clip');
		const first = getTrack(asset);
		expect(await first).toBeNull();
		expect(getTrack(asset)).toBe(first);
		expect(dispose).toHaveBeenCalledTimes(1);
		clear();
		expect(await getTrack(asset)).toBeInstanceOf(track);
		expect(lookup).toHaveBeenCalledTimes(2);
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it('disposes a failed input and retries', async () => {
		mockTrack().mockRejectedValueOnce(new Error('invalid media'));
		const dispose = vi.spyOn(Input.prototype, 'dispose');
		const asset = mediaAsset('clip');
		expect(await getTrack(asset)).toBeNull();
		expect(await getTrack(asset)).toBeInstanceOf(track);
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it('never holds a blob stream open', async () => {
		const stream = vi.spyOn(Blob.prototype, 'stream');
		const slice = vi.spyOn(Blob.prototype, 'slice');
		await getTrack(mediaAsset('clip', new File([new Uint8Array(4096)], 'clip.mp4')));
		expect(slice).toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
	});

	it('retries if reading the handle throws synchronously', async () => {
		mockTrack();
		const asset = mediaAsset('clip');
		vi.spyOn(asset.handle, 'getFile').mockImplementationOnce(() => { throw new Error('unreadable'); });
		expect(await getTrack(asset)).toBeNull();
		expect(await getTrack(asset)).toBeInstanceOf(track);
	});

	it('keeps a newer entry when an earlier lookup fails after reset', async () => {
		const started = Promise.withResolvers<void>();
		const failed = Promise.withResolvers<never>();
		mockTrack().mockImplementationOnce(() => {
			started.resolve();
			return failed.promise;
		});
		const asset = mediaAsset('clip');
		const first = getTrack(asset);
		await started.promise;
		clear();
		const second = getTrack(asset);
		expect(second).not.toBe(first);
		failed.reject(new Error('invalid media'));
		expect(await first).toBeNull();
		expect(getTrack(asset)).toBe(second);
		expect(await second).toBeInstanceOf(track);
	});
});

it('shares and resets keyframe indexes by track identity', () => {
	const first: InputVideoTrack = Object.create(InputVideoTrack.prototype);
	const second: InputVideoTrack = Object.create(InputVideoTrack.prototype);
	vi.spyOn(EncodedPacketSink.prototype, 'getFirstKeyPacket').mockResolvedValue(null);
	const index = getKeyframeIndex('clip', first);
	expect(getKeyframeIndex('alias', first)).toBe(index);
	expect(getKeyframeIndex('clip', second)).not.toBe(index);
	clearKeyframeIndexCache();
	expect(getKeyframeIndex('clip', first)).not.toBe(index);
});

// Generate a fixture and run the diagnostic from the repo root:
// ffmpeg -f lavfi -i color=s=16x16:r=2:d=1 -f lavfi -i anullsrc=r=8000:cl=mono -t 1 -c:v libx264 -c:a aac /tmp/r5-cache.mp4
// TRACK_CACHE_GC_FIXTURE=/tmp/r5-cache.mp4 node_modules/.bin/vitest run --pool=forks --execArgv=--expose-gc --no-cache --exclude '**/.squad/**' packages/runtime/src/media/track-cache.test.ts -t 'GC retention diagnostic'
const retentionFixture = process.env.TRACK_CACHE_GC_FIXTURE;
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

it.runIf(retentionFixture)('releases inactive media in the GC retention diagnostic', async () => {
	const gc = globalThis.gc;
	expect(gc, 'Run Node with --expose-gc').toBeTypeOf('function');
	const bytes = await readFile(retentionFixture!);
	const control = mediaAsset('control', new File([bytes], 'control.mp4'));

	async function observe(asset: VideoAsset) {
		const [audio, video, file] = await Promise.all([
			getAudioTrack(asset), getVideoTrack(asset), asset.handle.getFile(),
		]);
		if (!audio || !video) throw new Error('The GC fixture must contain audio and video tracks');
		const index = getKeyframeIndex(asset.id, video);
		for (let i = 0; i < 100 && index.floor(Infinity) === null; i++) await nextTurn();
		expect(index.floor(Infinity), 'The GC fixture must have an indexed keyframe').not.toBeNull();
		return { file: new WeakRef(file), audio: new WeakRef(audio), video: new WeakRef(video), index: new WeakRef(index) };
	}

	const live = await observe(control);
	const inactive: Awaited<ReturnType<typeof observe>>[] = [];
	for (let i = 0; i < 24; i++) {
		inactive.push(await observe(mediaAsset(`clip-${i}`, new File([bytes], `clip-${i}.mp4`))));
	}

	for (let i = 0; i < 8; i++) {
		await nextTurn();
		gc!();
	}

	const counts = Object.fromEntries((['file', 'audio', 'video', 'index'] as const).map((key) => [
		key, inactive.filter((refs) => refs[key].deref() !== undefined).length,
	]));
	console.info('Inactive media still reachable', counts);
	const [audio, video] = await Promise.all([getAudioTrack(control), getVideoTrack(control)]);
	expect(live.file.deref()).toBe(await control.handle.getFile());
	expect(live.audio.deref()).toBe(audio);
	expect(live.video.deref()).toBe(video);
	expect(live.index.deref()).toBe(getKeyframeIndex(control.id, video!));
	expect(counts).toEqual({ file: 0, audio: 0, video: 0, index: 0 });
}, 15_000);
