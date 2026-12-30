/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

type OfflineClock = Pick<OfflineAudioContext, 'sampleRate' | 'length' | 'suspend' | 'resume' | 'startRendering'>;

/** Render already-scheduled audio in ~100 ms blocks. OfflineAudioContext
 * quantizes suspend times to the rendering quantum (128 samples by default).
 * Schedule the next stop before resuming so audio never outruns the scene. */
export function createAudioClock(context: OfflineClock) {
	const quantum = 128;
	const block = Math.max(1, Math.floor(context.sampleRate / (10 * quantum))) * quantum;
	let rendered = 0;
	let completion: Promise<AudioBuffer> | undefined;
	let paused = false;
	let pendingStop: PromiseWithResolvers<void> | undefined;

	async function release() {
		if (!paused) return;
		paused = false;
		await context.resume();
	}

	async function run() {
		if (completion) return release();
		completion = context.startRendering();
		// One failure handler for the whole export. Racing each stop against
		// completion would retain a promise per block until the very end.
		void completion.catch(error => pendingStop?.reject(error));
	}

	return {
		async advance(seconds: number) {
			const limit = Math.min(context.length - quantum, Math.floor(seconds * context.sampleRate));
			while (rendered + block <= limit) {
				const next = rendered + block;
				const stop = Promise.withResolvers<void>();
				pendingStop = stop;
				context.suspend(next / context.sampleRate).then(stop.resolve, stop.reject);
				try {
					await Promise.all([run(), stop.promise]);
				} finally {
					pendingStop = undefined;
				}
				paused = true;
				rendered = next;
			}
		},
		async finish() {
			await run();
			await completion;
		},
		release,
	};
}
