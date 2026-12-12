/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
	setActive, framesToSeconds, formatTimecode, assert, store,
	assetSystem, playbackSystem, motionSystem, transformSystem, renderSystem,
	Silent, Workarea, Playback, Computed,
	Time, FrameRate, RenderSurface, AudioEngine,
} from '@diffusionstudio/runtime';

import { captureScene, normalizeSceneTransform, resolverSystem, warmupAssets } from './encoder';
import { scaleSize } from './utils';
import { encodePng } from './png';

import type { World } from 'koota';
import type { ImageEncoderConfig } from './interfaces';

/** One capture: the PNG bytes plus the timecode of the frame rendered, e.g. `01s15f`. */
export type CapturedImage = { png: Uint8Array; timecode: string };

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

	await warmupAssets(world);

	const computed = store(world, Computed);
	const playback = store(world, Playback);

	const frameRate = world.get(FrameRate)?.value ?? 30;
	const sceneWidth = computed.width[sceneId]!;
	const sceneHeight = computed.height[sceneId]!;
	const sceneEnd = computed.end[sceneId]!;

	// Frame 0 is the export's frame 0: the workarea's first frame.
	const workarea = scene.get(Workarea);
	const workareaStart = workarea ? Math.max(0, Math.min(sceneEnd, workarea.start)) : 0;
	const playheadStartSeconds = framesToSeconds(workareaStart, frameRate);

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

	let canceled = false;
	const cancel = () => (canceled = true);

	/** The sink must consume or copy the canvas before it resolves. */
	const renderFrames = async (
		sink: (frame: number, canvas: HTMLCanvasElement, timecode: string) => Promise<void>,
	): Promise<FrameRenderResult> => {
		try {
			const frameDuration = 1 / frameRate;

			for (const frame of order) {
				if (canceled) {
					return { type: 'canceled' };
				}

				const playheadSeconds = playheadStartSeconds + frame * frameDuration;

				// The export's tick, verbatim: the encoder owns the playhead and
				// writes both seconds + frames before each systems pass.
				computed.localTimeInSeconds[sceneId] = playheadSeconds;
				computed.localTime[sceneId] = Math.round(playheadSeconds * frameRate);
				const time = world.get(Time)!;
				world.set(Time, { delta: frameDuration * 1000, now: time.now + frameDuration * 1000 });

				assetSystem(world);
				playbackSystem(world);
				await resolverSystem(world);
				motionSystem(world);
				// May be changed by a system
				normalizeSceneTransform(world, sceneId);
				transformSystem(world);
				renderSystem(world);

				await sink(frame, canvas, formatTimecode(playheadSeconds, frameRate));
			}

			return { type: 'success' };
		} catch (e) {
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
			images.set(frame, { png: await encodePng(canvas), timecode });
		});
		if (result.type !== 'success') return result;
		return { type: 'success', data: config.frames.map((frame) => images.get(frame)!) };
	};

	return {
		render,
		renderFrames,
		cancel,
		resize,
		bounds: { width: sceneWidth, height: sceneHeight },
	};
}

