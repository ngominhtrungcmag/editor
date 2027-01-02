/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { CanvasSink, Input, InputVideoTrack, type WrappedCanvas } from 'mediabunny';
import { afterEach, expect, it, vi } from 'vitest';
import { VideoExporter } from './video';

import type { VideoAsset } from '@orbital/assets';

const file = new File([], 'clip.mp4');
function asset(getFile = async () => file): VideoAsset {
	return {
		id: 'clip', type: 'VIDEO', path: file.name, source: file.name, createdAt: '', mimeType: 'video/mp4',
		duration: 12, width: 32, height: 16, frameRate: 1, bitRate: 0,
		handle: { getFile, getOriginal: getFile },
	};
}

function stubTrack(firstTimestamp = async () => 0) {
	return vi.spyOn(Input.prototype, 'getPrimaryVideoTrack').mockImplementation(async () =>
		Object.assign(Object.create(InputVideoTrack.prototype), { getFirstTimestamp: firstTimestamp }));
}

function frame(timestamp: number): WrappedCanvas {
	// The caller can keep drawing a borrowed canvas after dropping the exporter.
	return { timestamp, duration: 1, canvas: { width: 32, height: 16 } as OffscreenCanvas };
}

afterEach(() => { vi.restoreAllMocks(); });

it('never opens an input after disposal while the file is loading', async () => {
	const fileRead = Promise.withResolvers<File>();
	const lookup = stubTrack();
	vi.spyOn(CanvasSink.prototype, 'canvases').mockImplementation(async function* () { yield frame(0); });
	const decoder = new VideoExporter(asset(() => fileRead.promise));
	decoder.dispose();
	fileRead.resolve(file);
	await decoder.initialized;
	await decoder.seekTo(0, 1);
	expect(lookup).not.toHaveBeenCalled();
	expect(decoder.toBitmap()).toBeNull();
});

it('disposes an input once if cancellation arrives during track initialization', async () => {
	const started = Promise.withResolvers<void>();
	const timestamp = Promise.withResolvers<number>();
	stubTrack(async () => { started.resolve(); return timestamp.promise; });
	const disposeInput = vi.spyOn(Input.prototype, 'dispose');
	const begin = vi.spyOn(CanvasSink.prototype, 'canvases').mockImplementation(async function* () { yield frame(0); });
	const decoder = new VideoExporter(asset());
	await started.promise;
	decoder.dispose();
	decoder.dispose();
	timestamp.resolve(0);
	await decoder.initialized;
	await decoder.seekTo(0, 1);
	expect(disposeInput).toHaveBeenCalledTimes(1);
	expect(begin).not.toHaveBeenCalled();
	expect(decoder.toBitmap()).toBeNull();
});

it('releases inputs on initialization failure instead of waiting for world teardown', async () => {
	stubTrack().mockResolvedValue(null);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const disposeInput = vi.spyOn(Input.prototype, 'dispose');
	const decoder = new VideoExporter(asset());
	await decoder.initialized;
	expect(decoder.errored).toBe(true);
	expect(disposeInput).toHaveBeenCalledTimes(1);
	decoder.dispose();
	expect(disposeInput).toHaveBeenCalledTimes(1);
});

it('keeps sequential seeks on one iterator and returns each rewound iterator before replacing it', async () => {
	stubTrack();
	let live = 0, peakLive = 0, closed = 0;
	const begin = vi.spyOn(CanvasSink.prototype, 'canvases').mockImplementation(async function* (start = 0) {
		peakLive = Math.max(peakLive, ++live);
		try {
			for (let i = start; ; i++) yield frame(i);
		} finally { live--; closed++; }
	});
	const decoder = new VideoExporter(asset());
	for (let i = 0; i < 10; i++) {
		await decoder.seekTo(2, 1);
		await decoder.seekTo(2, 1);
		await decoder.seekTo(0, 1);
	}
	const borrowed = decoder.toBitmap();
	expect(borrowed).not.toBeNull();
	decoder.dispose();
	decoder.dispose();
	await Promise.resolve(); // Let the generator finish its return().
	expect(begin).toHaveBeenCalledTimes(11);
	expect({ peakLive, live, closed }).toEqual({ peakLive: 1, live: 0, closed: 11 });
	expect(decoder.toBitmap()).toBeNull();
	expect([borrowed!.width, borrowed!.height]).toEqual([32, 16]);
});

it('does not publish a frame from an in-flight read or re-open a queued seek after disposal', async () => {
	stubTrack();
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const closed = vi.fn();
	const begin = vi.spyOn(CanvasSink.prototype, 'canvases').mockImplementation(async function* () {
		try { started.resolve(); await resume.promise; yield frame(1); }
		finally { closed(); }
	});
	const decoder = new VideoExporter(asset());
	const forward = decoder.seekTo(1, 1);
	await started.promise;
	const rewind = decoder.seekTo(0, 1);
	decoder.dispose();
	resume.resolve();
	await Promise.all([forward, rewind]);
	expect(begin).toHaveBeenCalledTimes(1);
	expect(closed).toHaveBeenCalledTimes(1);
	expect(decoder.toBitmap()).toBeNull();
});

it('surfaces an active decode error but ignores an input interruption from teardown', async () => {
	stubTrack();
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	vi.spyOn(CanvasSink.prototype, 'canvases')
		.mockImplementationOnce(async function* () { throw new Error('bad packet'); })
		.mockImplementationOnce(async function* () {
			started.resolve();
			await resume.promise;
			throw new Error('input disposed');
		});
	const failed = new VideoExporter(asset());
	await expect(failed.seekTo(0, 1)).rejects.toThrow('bad packet');
	failed.dispose();

	const canceled = new VideoExporter(asset());
	const read = canceled.seekTo(0, 1);
	await started.promise;
	canceled.dispose();
	resume.resolve();
	await expect(read).resolves.toBeUndefined();
	expect(canceled.toBitmap()).toBeNull();
});
