/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Capability and throughput probes for the browser-side encoder.
 *
 * WebCodecs does not expose the encoder that was ultimately selected by the
 * platform. A successful `isConfigSupported` call therefore proves codec
 * configuration support only. It must never be reported as proof of hardware
 * acceleration or zero-copy execution.
 */

export type EncoderProbeConfig = {
	codec: string;
	width: number;
	height: number;
	bitrate?: number;
	framerate?: number;
};

export type EncoderCodecCapability = EncoderProbeConfig & {
	supported: boolean;
	error?: string;
};

export type EncoderCapabilityReport = {
	webCodecs: boolean;
	videoFrame: boolean;
	offscreenCanvas: boolean;
	codecs: EncoderCodecCapability[];
	zeroCopy: 'possible' | 'unavailable' | 'unknown';
	hardwareAcceleration: 'unknown';
};

export type EncoderCapabilityRuntime = {
	videoEncoder?: {
		isConfigSupported(config: EncoderProbeConfig & { hardwareAcceleration?: 'prefer-hardware' }):
			Promise<{ supported?: boolean }>;
	};
	videoFrame?: boolean;
	offscreenCanvas?: boolean;
};

export const DEFAULT_ENCODER_PROBES: readonly EncoderProbeConfig[] = [
	{ codec: 'avc1.42001f', width: 1280, height: 720, bitrate: 4_000_000, framerate: 30 },
	{ codec: 'vp09.00.10.08', width: 1280, height: 720, bitrate: 4_000_000, framerate: 30 },
	{ codec: 'av01.0.04M.08', width: 1280, height: 720, bitrate: 4_000_000, framerate: 30 },
];

function defaultRuntime(): EncoderCapabilityRuntime {
	return {
		videoEncoder: typeof VideoEncoder === 'undefined' ? undefined : VideoEncoder,
		videoFrame: typeof VideoFrame !== 'undefined',
		offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
	};
}

/** Probes browser codec configuration support without encoding or allocating frames. */
export async function probeEncoderCapabilities(options?: {
	probes?: readonly EncoderProbeConfig[];
	runtime?: EncoderCapabilityRuntime;
}): Promise<EncoderCapabilityReport> {
	const runtime = options?.runtime ?? defaultRuntime();
	const webCodecs = runtime.videoEncoder !== undefined;
	const codecs: EncoderCodecCapability[] = [];

	for (const probe of options?.probes ?? DEFAULT_ENCODER_PROBES) {
		if (!runtime.videoEncoder) {
			codecs.push({ ...probe, supported: false, error: 'VideoEncoder is unavailable.' });
			continue;
		}
		try {
			const result = await runtime.videoEncoder.isConfigSupported({ ...probe, hardwareAcceleration: 'prefer-hardware' });
			codecs.push({ ...probe, supported: result.supported === true });
		} catch (error) {
			codecs.push({ ...probe, supported: false, error: error instanceof Error ? error.message : String(error) });
		}
	}

	const videoFrame = runtime.videoFrame === true;
	const offscreenCanvas = runtime.offscreenCanvas === true;
	return {
		webCodecs,
		videoFrame,
		offscreenCanvas,
		codecs,
		// These APIs make a zero-copy path possible, but do not prove that the
		// active browser/driver is using one. A real capture benchmark is needed.
      zeroCopy: webCodecs && videoFrame && offscreenCanvas ? 'possible' : 'unavailable',
		hardwareAcceleration: 'unknown',
	};
}

export type EncoderBenchmark = {
	frames: number;
	elapsedMs: number;
	framesPerSecond: number;
	status: 'completed' | 'failed';
	error?: string;
};

/** Measures an injected frame-encode loop without assuming a hardware backend. */
export async function benchmarkEncoder(options: {
	frames: number;
	encodeFrame: (frame: number) => void | Promise<void>;
	now?: () => number;
}): Promise<EncoderBenchmark> {
	if (!Number.isSafeInteger(options.frames) || options.frames < 1) {
		throw new RangeError('frames must be a positive safe integer');
	}
	const now = options.now ?? (() => (typeof performance === 'undefined' ? Date.now() : performance.now()));
	const started = now();
	try {
		for (let frame = 0; frame < options.frames; frame++) await options.encodeFrame(frame);
		const elapsedMs = Math.max(0, now() - started);
		return {
			frames: options.frames,
			elapsedMs,
			framesPerSecond: elapsedMs === 0 ? Infinity : (options.frames * 1000) / elapsedMs,
			status: 'completed',
		};
	} catch (error) {
		const elapsedMs = Math.max(0, now() - started);
		return {
			frames: options.frames,
			elapsedMs,
			framesPerSecond: 0,
			status: 'failed',
			error: error instanceof Error ? error.message : String(error),
		};
	}
}
