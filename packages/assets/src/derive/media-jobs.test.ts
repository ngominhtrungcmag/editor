/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';
import { deriveThumbnail } from './thumbnail';
import { deriveWaveform } from './waveform';
import { mediaJobLimit, runMediaJob, setMediaJobPressure } from './media-jobs';

afterEach(() => {
	setMediaJobPressure(false);
	vi.unstubAllGlobals();
});

it('leaves headroom for the foreground across machines', () => {
	expect(mediaJobLimit(2)).toBe(1);
	expect(mediaJobLimit(8)).toBe(2);
	expect(mediaJobLimit(15)).toBe(3);
	expect(mediaJobLimit(128)).toBe(4);
});

it('shares admission across waveform and thumbnail callers and frees a slot on failure', async () => {
	setMediaJobPressure(true);
	const running = Promise.withResolvers<Worker>();
	const terminate = vi.fn();
	vi.stubGlobal('Worker', class {
		constructor() { running.resolve(this as unknown as Worker); }
		postMessage() {}
		terminate = terminate;
	});
	const decode = vi.fn().mockRejectedValue(new Error('bad image'));
	vi.stubGlobal('createImageBitmap', decode);
	const file = new Blob();
	const audio = deriveWaveform(file);
	const thumbnail = deriveThumbnail(file, 'image/png');
	const rejected = expect(thumbnail).rejects.toThrow('bad image');
	const worker = await running.promise;
	expect(decode).not.toHaveBeenCalled();
	worker.onmessage?.(new MessageEvent('message', { data: { peaks: null } }));
	await expect(audio).resolves.toBeNull();
	await rejected;
	expect(terminate).toHaveBeenCalledOnce();
	await expect(deriveThumbnail(file, 'image/png')).rejects.toThrow('bad image');
	expect(decode).toHaveBeenCalledTimes(2);
});

it('does not interrupt running jobs when pressure lowers the admission limit', async () => {
	const limit = mediaJobLimit(globalThis.navigator?.hardwareConcurrency || 4);
	const active = Array.from({ length: limit }, () => Promise.withResolvers<void>());
	const completed = active.map(slot => runMediaJob(() => slot.promise));
	const queued = vi.fn(async () => 'next');
	setMediaJobPressure(true);
	const next = runMediaJob(queued);
	for (const slot of active.slice(1)) slot.resolve();
	await Promise.all(completed.slice(1));
	expect(queued).not.toHaveBeenCalled();
	active[0]!.resolve();
	await expect(next).resolves.toBe('next');
	await completed[0];
});
