/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FrameCache } from './frame-cache';
import { SequenceDecoder } from './sequence';
import type { SequenceAsset } from '@orbital/assets';

const canvases = new Set<{ width: number; height: number }>();
const drawImage = vi.fn();

beforeEach(() => {
	vi.stubGlobal('VideoFrame', class {});
	vi.stubGlobal('OffscreenCanvas', class {
		constructor(public width: number, public height: number) {
			canvases.add(this);
		}
		getContext() {
			return { drawImage, clearRect() {}, resetTransform() {}, translate() {}, rotate() {}, save() {}, restore() {} };
		}
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	canvases.clear();
	drawImage.mockReset();
});

it.each([0, 90, 180, 270])('keeps only the budgeted atlas for 4K at %i degrees', rotation => {
	const cache = new FrameCache({ pixels: 1280 * 720, count: 30 });
	cache.rotation = rotation;
	cache.insert({ width: 3840, height: 2160 } as ImageBitmap, 0);
	const pixels = () => [...canvases].reduce((total, c) => total + c.width * c.height, 0);
	expect(pixels()).toBe(cache.allocatedPixels);
	expect(cache.allocatedPixels).toBe(30 * 1280 * 720);
	cache.dispose();
	expect(pixels()).toBe(0);
});

it('distinguishes new pixels for the same frame index after an atlas is released', () => {
	const cache = new FrameCache({ pixels: 16 * 16, count: 16 });
	const frame = { width: 16, height: 16 } as ImageBitmap;
	cache.insert(frame, 0);
	const original = cache.findTile(0)?.revision;
	cache.insert(frame, 0);
	expect(cache.findTile(0)?.revision).toBe(original);
	cache.dispose();
	cache.insert(frame, 0);
	expect(cache.findTile(0)?.revision).not.toBe(original);
});

function sequence(cached: boolean, getFile = async () => new File([], '1.png')) {
	const entry = { kind: 'file', getFile };
	return new SequenceDecoder({
		width: 16, height: 16, frameRate: 30, directoryHandle: new Map([['1.png', entry]]),
	} as unknown as SequenceAsset, cached);
}

it('skips decoding if the sequence was disposed during the file read', async () => {
	const started = Promise.withResolvers<void>();
	const pending = Promise.withResolvers<File>();
	const file = new File([], '1.png');
	const getFile = vi.fn(async () => { started.resolve(); return pending.promise; });
	getFile.mockResolvedValueOnce(file); // initialization probe
	const decode = vi.fn();
	vi.stubGlobal('createImageBitmap', decode);
	const decoder = sequence(false, getFile);
	await decoder.initialized;
	const seek = decoder.seekTo(0, 30);
	await started.promise;
	decoder.dispose();
	pending.resolve(file);
	await seek;
	expect(decode).not.toHaveBeenCalled();
});

it.each([true, false])('closes the bitmap after a failed draw (cache: %s)', async cached => {
	const close = vi.fn();
	vi.stubGlobal('createImageBitmap', async () => ({ width: 16, height: 16, close }));
	drawImage.mockImplementation(() => { throw new Error('draw failed'); });
	const decoder = sequence(cached);
	try {
		await decoder.initialized;
		await decoder.seekTo(0, 30);
		await decoder['seekLock'];
		expect(drawImage).toHaveBeenCalledOnce();
		expect(close).toHaveBeenCalledOnce();
		expect(decoder.cache.has(0)).toBe(false);
	} finally {
		decoder.dispose();
	}
});
