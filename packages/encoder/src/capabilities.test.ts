import { describe, expect, it } from 'vitest';

import { benchmarkEncoder, probeEncoderCapabilities } from './capabilities';

describe('encoder capability probes', () => {
	it('does not claim hardware acceleration from codec support', async () => {
		const report = await probeEncoderCapabilities({
			runtime: {
				videoEncoder: { isConfigSupported: async () => ({ supported: true }) },
				videoFrame: true,
				offscreenCanvas: true,
			},
			probes: [{ codec: 'avc1.42001f', width: 1280, height: 720 }],
		});
		expect(report.codecs[0]?.supported).toBe(true);
		expect(report.zeroCopy).toBe('possible');
		expect(report.hardwareAcceleration).toBe('unknown');
	});

	it('reports deterministic throughput for an injected frame loop', async () => {
		let clock = 0;
		const report = await benchmarkEncoder({
			frames: 3,
			now: () => clock,
			encodeFrame: async (frame) => {
				expect(frame).toBeGreaterThanOrEqual(0);
				clock += 10;
			},
		});
		expect(report).toMatchObject({ frames: 3, elapsedMs: 30, status: 'completed' });
		expect(report.framesPerSecond).toBe(100);
	});

	it('does not report a zero-copy path without WebCodecs', async () => {
		const report = await probeEncoderCapabilities({
			runtime: { videoFrame: true, offscreenCanvas: true },
			probes: [],
		});
		expect(report.zeroCopy).toBe('unavailable');
	});

	it('records codec probe failures without aborting the remaining probes', async () => {
		const report = await probeEncoderCapabilities({
			runtime: { videoEncoder: { isConfigSupported: async (config) => {
				if (config.codec === 'bad') throw new Error('unsupported codec');
				return { supported: false };
			} } },
			probes: [{ codec: 'bad', width: 2, height: 2 }, { codec: 'good', width: 2, height: 2 }],
		});
		expect(report.codecs).toEqual([
			expect.objectContaining({ codec: 'bad', supported: false, error: 'unsupported codec' }),
			expect.objectContaining({ codec: 'good', supported: false }),
		]);
	});

	it('returns a failed benchmark with elapsed time when encoding throws', async () => {
		let clock = 5;
		const report = await benchmarkEncoder({ frames: 2, now: () => clock, encodeFrame: async (frame) => {
			clock += 4;
			if (frame === 1) throw new Error('frame failed');
		} });
		expect(report).toMatchObject({ frames: 2, elapsedMs: 8, framesPerSecond: 0, status: 'failed', error: 'frame failed' });
	});

	it('rejects non-positive benchmark frame counts', async () => {
		await expect(benchmarkEncoder({ frames: 0, encodeFrame: () => {} })).rejects.toThrow(RangeError);
	});

	it('marks every configured codec unavailable when VideoEncoder is absent', async () => {
		const report = await probeEncoderCapabilities({
			runtime: { videoFrame: false, offscreenCanvas: false },
			probes: [{ codec: 'avc1', width: 2, height: 2 }, { codec: 'vp09', width: 2, height: 2 }],
		});
		expect(report.webCodecs).toBe(false);
		expect(report.codecs).toEqual([
			expect.objectContaining({ codec: 'avc1', supported: false, error: 'VideoEncoder is unavailable.' }),
			expect.objectContaining({ codec: 'vp09', supported: false, error: 'VideoEncoder is unavailable.' }),
		]);
		expect(report.zeroCopy).toBe('unavailable');
	});
});
