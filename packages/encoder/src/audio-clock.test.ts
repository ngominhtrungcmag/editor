/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { createAudioClock } from './audio-clock';

function clock() {
	const done = Promise.withResolvers<AudioBuffer>();
	const context = {
		sampleRate: 48000, length: 48001,
		suspend: vi.fn(async (_time: number) => {}),
		startRendering: vi.fn(() => done.promise),
		resume: vi.fn(async () => {}),
	};
	return { context, done, audio: createAudioClock(context) };
}

it('only renders complete, scheduled blocks and drains the partial tail', async () => {
	const { context, done, audio } = clock();
	await audio.advance(0);
	expect(context.startRendering).not.toHaveBeenCalled();
	await audio.advance(0.52);
	expect(context.startRendering).toHaveBeenCalledOnce();
	expect(context.suspend.mock.calls.length).toBeGreaterThan(0);
	for (const [time] of context.suspend.mock.calls) expect(time).toBeLessThanOrEqual(0.52);
	done.resolve({} as AudioBuffer);
	await audio.finish();
	expect(context.resume.mock.calls.length).toBe(context.suspend.mock.calls.length);
});

it('propagates a failed render while waiting for a stop', async () => {
	const { context, done, audio } = clock();
	context.suspend.mockReturnValueOnce(new Promise<void>(() => {}));
	const step = audio.advance(0.25);
	done.reject(new Error('offline render failed'));
	await expect(step).rejects.toThrow('offline render failed');
});

it('renders short clips without suspending past their end', async () => {
	const { context, done, audio } = clock();
	context.length = 257;
	await audio.advance(1);
	done.resolve({} as AudioBuffer);
	await audio.finish();
	expect(context.startRendering).toHaveBeenCalledOnce();
	expect(context.suspend).not.toHaveBeenCalled();
});

it('releases a suspended render on cancellation without starting unused audio', async () => {
	const { context, audio } = clock();
	await audio.release();
	expect(context.startRendering).not.toHaveBeenCalled();
	await audio.advance(0.5);
	await audio.release();
	await audio.release();
	expect(context.resume.mock.calls.length).toBe(context.suspend.mock.calls.length);
});
