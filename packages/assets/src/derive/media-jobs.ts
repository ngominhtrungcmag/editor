/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** Leave cores available for playback, encoding and Chromium's own threads. */
export function mediaJobLimit(cores: number): number {
	return Math.max(1, Math.min(4, Math.floor(cores / 4)));
}

const normalLimit = mediaJobLimit(globalThis.navigator?.hardwareConcurrency || 4);
const pending: Array<() => void> = [];
let limit = normalLimit;
let running = 0;

function drain() {
	while (running < limit && pending.length > 0) {
		running++;
		pending.shift()!();
	}
}

/** Pressure changes admission for new work; running jobs keep their slot. */
export function setMediaJobPressure(pressured: boolean): void {
	limit = pressured ? 1 : normalLimit;
	drain();
}

/** Shared by independent asset derivations; never wraps playback or export. */
export function runMediaJob<T>(task: () => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		pending.push(() => {
			void Promise.resolve().then(task).then(resolve, reject).finally(() => {
				running--;
				drain();
			});
		});
		drain();
	});
}
