/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
	setActive, formatTimecode, assert, store,
	applyFrameClockToWorld, applyCompositionToWorld, assertCompositionDefinition,
	isReadinessCancelledError, resolveWorldComposition,
	assetSystem, playbackSystem, motionSystem, transformSystem, renderSystem,
	Composition, Silent, Playback,
	RenderSurface, AudioEngine,
} from '@orbital/runtime';

import type { WaitUntilReadyOptions } from '@orbital/runtime';

import { captureScene, normalizeSceneTransform, resolverSystem, warmupAssets } from './encoder';
import { hashPngBytes } from './frame-hash';
import { encodeRange, hasOwnTiming, scaleSize } from './utils';
import { encodeImage, encodePng } from './png';

import type { World } from 'koota';
import type { ImageEncoderConfig } from './interfaces';

/** One capture: the PNG bytes plus the timecode of the frame rendered, e.g. `01s15f`. */
export type CapturedImage = { png: Uint8Array; timecode: string; hash?: string; format?: 'png' | 'jpeg' | 'webp' };

type FrameRenderResult =
	| { type: 'success' }
	| { type: 'canceled' }
	| { type: 'error'; error: Error };

export type ImageExportResult =
	| { type: 'success'; data: CapturedImage[] }
	| Exclude<FrameRenderResult, { type: 'success' }>;

/**
 * Renders single frames of the scene a capture world holds.
 *
 * `world` is the caller's, built for this capture and holding the scene as
 * the stage's only child — the same arrangement `createEncoder` takes, and
 * for the same reason. A frame here is the frame an export would encode: the
 * canvas is the scene's own size, frame 0 is the workarea's first frame, and
 * the world is stepped the way an export steps it — the same systems, in the
 * same order, forward only. Seeking runs the project's own code, and a
 * DOM-backed node keeps what a seek did to it, so requested frames are
 * rendered in ascending order whatever order they were asked in, and never
 * measured or pre-rolled ahead of the first one drawn.
 */
export async function createImageEncoder(world: World, config: ImageEncoderConfig) {
	assert(config.frames.length > 0, 'No frames requested');

	const scene = captureScene(world);
	const sceneId = scene.id();
	const ownTiming = hasOwnTiming(world, { composition: config.composition });

	// Block invalid composition contracts before warming up assets or rendering frames.
	if (config.composition !== undefined) {
		applyCompositionToWorld(world, config.composition);
	} else if (world.get(Composition) != null) {
		assertCompositionDefinition(world.get(Composition));
	}

	const canvas = world.get(RenderSurface)?.canvas;
	assert(canvas instanceof HTMLCanvasElement, 'The capture world has no canvas to draw into');

	// Never started — image capture is video-only; the context is only there
	// for the lazy audio-bus wiring to have something to bind to.
	world.set(AudioEngine, { context: new OfflineAudioContext(2, 1, 48000) });

	// Silence the world so the playback system never initializes audio
	// decoders. On the world rather than as a `Muted` on every node: what the
	// scene holds is still audio, and a `<captions>` that has to transcribe
	// its scene during the warmup below asks exactly that question.
	world.add(Silent);

	const abortController = new AbortController();
	let cleanupSignal: (() => void) | undefined;
	if (config.signal) {
		if (config.signal.aborted) {
			abortController.abort(config.signal.reason);
		} else {
			const onAbort = () => abortController.abort(config.signal?.reason);
			config.signal.addEventListener('abort', onAbort, { once: true });
			cleanupSignal = () => config.signal?.removeEventListener('abort', onAbort);
		}
	}

	const readinessOptions: WaitUntilReadyOptions = {
		timeoutMs: config.readinessTimeoutMs,
		signal: abortController.signal,
	};

	try {
		config.onPhase?.('warmup');
		await warmupAssets(world, readinessOptions);
	} catch (error) {
		// Construction can fail before an encoder is returned to the caller.
		// Remove the bridge listener here so an aborted capture never retains it.
		cleanupSignal?.();
		cleanupSignal = undefined;
		throw error;
	}

	const playback = store(world, Playback);

	const composition = resolveWorldComposition(world, scene, config.composition);
	const frameRate = composition.fps;
	const sceneWidth = composition.width;
	const sceneHeight = composition.height;

	// Frame 0 is the export's frame 0: the workarea's first frame.
	const { start: workareaStart, end: workareaEnd } = encodeRange(scene, composition, ownTiming);

	setActive(world, scene);
	playback.playing[sceneId] = true;
	playback.loop[sceneId] = false;
	playback.speed[sceneId] = 1;

	// Ascending and deduplicated: the render loop only ever moves the world
	// forward, the way an export advances — never back.
	const order = [...new Set(config.frames)].sort((a, b) => a - b);

	/** Re-target the output height; callers that lay frames out do this once sized. */
	const resize = (height?: number) => {
		const scale = Math.round((height ?? sceneHeight) * 1e6 / sceneHeight) / 1e6;
		const output = scaleSize(sceneWidth, sceneHeight, scale);
		canvas.width = output.width;
		canvas.height = output.height;
		world.set(RenderSurface, { resolution: output.scale });
		return output;
	};

	resize(config.resolution);

	let canceled = abortController.signal.aborted;
	let disposed = false;
	const dispose = () => {
		if (disposed) return;
		disposed = true;
		canceled = true;
		config.onPhase?.('dispose');
		if (!abortController.signal.aborted) abortController.abort();
		cleanupSignal?.();
		cleanupSignal = undefined;
	};
	const cancel = () => {
		canceled = true;
		if (!abortController.signal.aborted) abortController.abort();
	};

	/** The sink must consume or copy the canvas before it resolves. */
	const renderFrames = async (
		sink: (frame: number, canvas: HTMLCanvasElement, timecode: string) => Promise<void>,
		frames: number[] = order,
		hooks?: {
			beforeFrame?: (frame: number) => void;
			beforeDraw?: (frame: number, canvas: HTMLCanvasElement) => void;
		},
	): Promise<FrameRenderResult> => {
		try {
			if (disposed) return { type: 'canceled', status: 'cancelled' } as FrameRenderResult;
			for (const frame of [...new Set(frames)].sort((a, b) => a - b)) {
				if (canceled || abortController.signal.aborted) {
					return { type: 'canceled', status: 'cancelled' } as FrameRenderResult;
				}

				config.onPhase?.('frame');
				hooks?.beforeFrame?.(frame);
				// The export's tick, verbatim: apply the canonical frame clock
				// before each systems pass so there is no accumulation drift.
				const sample = applyFrameClockToWorld(world, sceneId, frame, workareaStart);

				assetSystem(world);
				playbackSystem(world);
				await resolverSystem(world, readinessOptions);
				if (canceled || abortController.signal.aborted || disposed) {
					return { type: 'canceled', status: 'cancelled' } as FrameRenderResult;
				}
				motionSystem(world);
				// May be changed by a system
				normalizeSceneTransform(world, sceneId);
				transformSystem(world);
				hooks?.beforeDraw?.(frame, canvas);
				renderSystem(world);

				config.onPhase?.('encode');
				await sink(frame, canvas, formatTimecode(sample.timelineTimeSeconds, frameRate));
				if (canceled || abortController.signal.aborted || disposed) {
					return { type: 'canceled', status: 'cancelled' } as FrameRenderResult;
				}
			}

			return { type: 'success' };
		} catch (e) {
			if (canceled || abortController.signal.aborted || isReadinessCancelledError(e)) {
				return { type: 'canceled', status: 'cancelled' } as FrameRenderResult;
			}
			return {
				type: 'error',
				error: e instanceof Error ? e : new Error('Unknown error'),
			};
		}
		// The world, its canvas and its decoders are the caller's to release.
	};

	const render = async (): Promise<ImageExportResult> => {
		const images = new Map<number, CapturedImage>();
		const result = await renderFrames(async (frame, canvas, timecode) => {
			const format = config.format ?? 'png';
			const png = format === 'png' ? await encodePng(canvas) : await encodeImage(canvas, format, config.quality);
			if (canceled || abortController.signal.aborted || disposed) return;
			images.set(frame, { png, timecode, hash: hashPngBytes(png), ...(format === 'png' ? {} : { format }) });
		});
		if (result.type !== 'success') return result;
		return { type: 'success', data: config.frames.map((frame) => images.get(frame)!) };
	};

	return {
		render,
		renderFrames,
		cancel,
		dispose,
		resize,
		bounds: { width: sceneWidth, height: sceneHeight },
		composition,
		durationInFrames: workareaEnd - workareaStart,
	};
}

