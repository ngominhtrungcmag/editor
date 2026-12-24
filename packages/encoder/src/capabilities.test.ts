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
});
