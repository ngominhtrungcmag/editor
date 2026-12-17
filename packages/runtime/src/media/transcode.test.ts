/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { findSilentSpans, waveformAsset, type PeakReducer, type SilenceScanner } from './transcode';

const { samples, dispose, sampleRate } = vi.hoisted(() => ({
	samples: vi.fn(), dispose: vi.fn(), sampleRate: vi.fn(() => 8820),
}));

vi.mock('mediabunny', () => ({
	ALL_FORMATS: [],
	BlobSource: class {},
	Input: class {
		dispose = dispose;
		getPrimaryAudioTrack() {
			return { sampleRate: sampleRate(), canDecode: () => true, getCodec: () => 'pcm-f32' };
		}
	},
	AudioSampleSink: class { samples = samples; },
}));

vi.mock('../actions/assets', () => ({ getAssetFile: () => new Blob() }));

const peaks = Uint8ClampedArray.of(12, 13, 0, 12, 13, 0, 12);

describe('waveform silence scan', () => {
	it('passes the original peaks, threshold and rounded minimum, including zero', () => {
		const scan = vi.fn<SilenceScanner>(() => Uint32Array.of(0, 1, 2, 4, 5, 7));
		expect(findSilentSpans(peaks, 1, scan)).toEqual(findSilentSpans(peaks, 1));
		expect(scan.mock.calls[0]?.[0]).toBe(peaks);
		expect(scan).toHaveBeenCalledWith(peaks, 12, 0);

		scan.mockReturnValue(Uint32Array.of(2, 4, 5, 7));
		expect(findSilentSpans(peaks, 4, scan)).toEqual(findSilentSpans(peaks, 4));
		expect(scan).toHaveBeenLastCalledWith(peaks, 12, 2);
	});

	it.each([
		['wrong type', () => [2, 4] as unknown as Uint32Array],
		['odd length', () => Uint32Array.of(2, 4, 5)],
		['out of bounds', () => Uint32Array.of(2, 4, 5, 8)],
		['overlap', () => Uint32Array.of(2, 4, 2, 4)],
		['empty span', () => Uint32Array.of(2, 2)],
		['too short', () => Uint32Array.of(0, 1)],
		['loud boundary', () => Uint32Array.of(1, 4)],
		['trap', () => { throw new WebAssembly.RuntimeError('trap'); }],
	] as const)('falls back to TypeScript after %s and never calls that scanner again', (_label, result) => {
		const scan = vi.fn(result);
		const expected = [{ start: 2, end: 4 }, { start: 5, end: 7 }];
		expect(findSilentSpans(peaks, 4, scan)).toEqual(expected);
		expect(findSilentSpans(peaks, 4, scan)).toEqual(expected);
		expect(scan).toHaveBeenCalledTimes(1);
	});

	it('keeps minima outside the Wasm integer range in TypeScript', () => {
		const scan = vi.fn(() => Uint32Array.of(0, 1));
		expect(findSilentSpans(peaks, 2 ** 34, scan)).toEqual([]);
		expect(scan).not.toHaveBeenCalled();
	});
});

describe('waveform peak sampling', () => {
	afterEach(() => vi.unstubAllGlobals());

	const asset = { type: 'AUDIO', duration: 2 } as Parameters<typeof waveformAsset>[0];

	function mockSamples(blocks: Float32Array[]) {
		const decoded = blocks.map((block) => ({
			numberOfChannels: 2,
			allocationSize: () => block.byteLength,
			copyTo: vi.fn((view: Float32Array) => view.set(block)),
			close: vi.fn(),
		}));
		samples.mockReturnValue(decoded);
		dispose.mockClear();
		vi.stubGlobal('OffscreenCanvas', class {
			getContext() {
				return {
					fillRect() {}, fillText() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
					measureText: () => ({ width: 0 }),
				};
			}
			convertToBlob() { return new Blob(); }
		});
		vi.stubGlobal('FileReader', class {
			result = 'data:image/png;base64,';
			onload!: () => void;
			readAsDataURL() { this.onload(); }
		});
		return decoded;
	}

	it('matches the per-channel sqrt reference across variable blocks and keeps scratch local', async () => {
		const blocks = [
			Float32Array.of(-0.25, 0.01, 0.02, 0.06),
			Float32Array.of(0.49, 0.03, 0.9, NaN),
			Float32Array.of(1, 2, 0, 0.04, 0, 0, 0, Infinity),
			Float32Array.of(0, -0.16),
		];
		const maxima = [0, 0, 0];
		blocks.flatMap((block) => [...block]).forEach((value, index) => {
			const peak = Math.floor(index / 6);
			maxima[peak] = Math.max(maxima[peak], Math.sqrt(Math.abs(value)));
		});
		const expected = Uint8ClampedArray.from(maxima, (max) => Math.floor(255 * max));
		const scanSilence = vi.fn<SilenceScanner>(() => new Uint32Array());
		const decoded = mockSamples(blocks);
		await waveformAsset(asset, { scanSilence });
		expect(scanSilence.mock.calls[0]?.[0]).toEqual(expected);
		const views = decoded.map((sample) => sample.copyTo.mock.calls[0]![0]);
		expect(views.map((view) => view.length)).toEqual(blocks.map((block) => block.length));
		expect(views[1].buffer).toBe(views[0].buffer);
		expect(views[3].buffer).toBe(views[2].buffer);
		for (const sample of decoded) expect(sample.close).toHaveBeenCalledTimes(1);
		expect(dispose).toHaveBeenCalledTimes(1);

		const next = mockSamples(blocks.slice(0, 1));
		await waveformAsset(asset);
		expect(next[0].copyTo.mock.calls[0]![0].buffer).not.toBe(views[0].buffer);
	});

	it.each([8006, 2000])('matches division-based buckets at sample rate %i', async (rate) => {
		const frames = new Float32Array(4010 * 2);
		frames[4002 * 2] = 1;
		frames[4003 * 2 + 1] = -0.25;
		const framesPerPeak = rate / 2940;
		const expected = new Uint8ClampedArray(Math.floor(4009 / framesPerPeak) + 1);
		expected[Math.floor(4002 / framesPerPeak)] = 255;
		expected[Math.floor(4003 / framesPerPeak)] = 127;
		const scanSilence = vi.fn<SilenceScanner>(() => new Uint32Array());
		const decoded = mockSamples([frames.subarray(0, 8004), frames.subarray(8004)]);
		sampleRate.mockReturnValueOnce(rate);
		await waveformAsset(asset, { scanSilence });
		expect(scanSilence.mock.calls[0]?.[0]).toEqual(expected);
		for (const sample of decoded) expect(sample.close).toHaveBeenCalledTimes(1);
	});

	it.each([
		['byte', Uint8Array.of(180), 180],
		['float', Float64Array.of(0.71), 181],
	] as const)('preserves reducer input and merges its %s boundary on fallback', async (_format, boundary, expected) => {
		const blocks = [Float32Array.of(0, 0), Float32Array.of(0.45, 0), Float32Array.of(0, 0, 0.01, 0)];
		const decoded = mockSamples(blocks);
		const scanSilence = vi.fn<SilenceScanner>(() => new Uint32Array());
		const reducePeaks = vi.fn<PeakReducer>()
			.mockReturnValueOnce(boundary)
			.mockImplementation(() => { throw new Error('reducer failed'); });
		await waveformAsset(asset, { scanSilence, reducePeaks });
		const firstInput = reducePeaks.mock.calls[0]![0];
		expect(firstInput).toEqual(blocks[0]);
		expect(firstInput.buffer).not.toBe(decoded[1].copyTo.mock.calls[0]![0].buffer);
		expect(reducePeaks).toHaveBeenCalledTimes(2);
		expect(scanSilence.mock.calls[0]?.[0]).toEqual(Uint8ClampedArray.of(expected, 25));
		for (const sample of decoded) expect(sample.close).toHaveBeenCalledTimes(1);
	});
});
