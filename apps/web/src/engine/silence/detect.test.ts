/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { DEFAULT_SILENCE_OPTIONS, Envelope, findSilences, silenceThreshold } from './detect';

const options = { ...DEFAULT_SILENCE_OPTIONS, hop: 0.125 };

it.each([[8000, 1], [22050, 2], [48000, 4]])('preserves envelope across block splits at %i Hz and %i channels', (rate, channels) => {
	const mono = Float32Array.from({ length: rate }, (_, frame) => (frame % 23 - 11) / 32);
	const pcm = Float32Array.from({ length: rate * channels }, (_, index) => mono[Math.floor(index / channels)]);
	const whole = new Envelope(0.125, 0.875, options);
	whole.push(mono, 1, rate, 0);
	whole.flush();

	const split = new Envelope(0.125, 0.875, options);
	for (let from = 0; from < rate; from += 127) {
		split.push(pcm.subarray(from * channels, (from + 127) * channels), channels, rate, from / rate);
	}
	split.flush();
	expect(split.levels).toEqual(whole.levels);
	expect(split.levels.every((value) => value > -100)).toBe(true);
});

it('folds interleaved channels and resets filter history after a gap or backward seek', () => {
	const rate = 8000;
	const envelope = new Envelope(0, 0.5, options);
	const silence = new Float32Array(rate / 8);
	const loud = new Float32Array(rate / 8).fill(0.75);
	envelope.push(loud, 1, rate, 0);
	envelope.push(silence, 1, rate, 0.375);
	envelope.push(Float32Array.from({ length: silence.length * 2 }, (_, index) => index % 2 ? -1 : 1),
		2, rate, 0.125);
	envelope.flush();
	expect(envelope.levels[0]).toBeGreaterThan(-100);
	expect(Array.from(envelope.levels.slice(1))).toEqual([-100, -100, -100]);
});

it('applies strict gate boundaries, minimum spans and padding in source time', () => {
	const gate = {
		...options, minThreshold: -40, maxThreshold: -40, hysteresis: 4,
		minSound: 0.25, minSilence: 0.25, padding: 0.125,
	};
	const envelope = new Envelope(2, 3.625, gate);
	envelope.levels.set([-40, -60, -39, -44, -60, -39, -44, -45, -60, -60, -39, -60, -60]);
	expect(silenceThreshold(envelope.levels, gate)).toBe(-40);
	expect(findSilences(envelope, gate)).toEqual([[2, 2.125], [3, 3.625]]);
	expect(silenceThreshold(new Float32Array(), gate)).toBeNull();
	expect(silenceThreshold(new Float32Array(10).fill(-20), gate)).toBeNull();
	expect(findSilences(new Envelope(0, 0, gate), gate)).toEqual([]);
});
