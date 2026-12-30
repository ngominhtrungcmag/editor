/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
	CanvasSource,
	Output,
	AudioSample,
	AudioSampleSource,
	canEncodeVideo,
} from 'mediabunny';
import {
	setActive,
	assert, store, isScene,
	applyFrameClockToWorld, applyCompositionToWorld, assertCompositionDefinition,
	awaitWorldReadiness, createFrameClock, isReadinessCancelledError, resolveDynamicMetadata, resolveWorldComposition,
	assetSystem, playbackSystem, motionSystem, transformSystem, renderSystem,
	AudioBus, AudioBusHandle,
	Composition, Geometry, Paint, Playback,
	AudioPlayback, Computed,
	Position, Offset, Rotation, Scale, Skew,
	MotionBlur, Readiness, RenderSurface, Silent, AudioEngine, Root,
	FramePromises,
	childrenOf,
} from '@orbital/runtime';

import type { WaitUntilReadyOptions } from '@orbital/runtime';

import { TargetBuffer } from './buffer';
import { createAudioClock } from './audio-clock';
import { createAacExport } from './aac-export';
import { trimAacMovie } from './aac-movie';
import { createOutputFormat } from './format';
import { createFrameAccumulator } from './motion-blur';
import { createProgressEvent, createProgressQueue, createRenderManifest } from './manifest';
import { computeOutputSize, encodeRange, hasOwnTiming } from './utils';

import type { Entity, World } from 'koota';
import type { EncoderConfig } from './interfaces';
import type { RenderManifestError, RenderStatus } from './manifest';
import type { ExportResult } from './types';

/**
 * The scene a capture world holds. An encoder takes the world as it is —
 * what to encode is the whole of what is in it — so a stage with anything
 * else under it is a caller that has not finished preparing the world.
 */
export function captureScene(world: World): Entity {
	const roots = childrenOf(world, world.get(Root)!);
	assert(roots.length === 1, `A capture world holds one scene, this one holds ${roots.length}`);

	const scene = roots[0]!;
	assert(isScene(scene), 'What the capture world holds is not a scene');
	return scene;
}

/**
 * Encodes the scene a capture world holds into a file.
 *
 * `world` is not the editor's: it is a world built for this encode, holding
 * the composition as it is to be written and nothing else — see the app's
 * capture builder, which renders the project into a fresh world and reduces
 * its stage to the one scene. Everything the encode needs is read from there:
 * the scene is the stage's only child, the frame rate is the world's, the
 * camera is the view it is drawn with, and the canvas the DOM-backed paints
 * attached themselves to is the one drawn into.
 *
 * The world stays the caller's — it built it, it disposes it. What is created
 * here is the audio context, the output, and the frames.
 */
export async function createEncoder(world: World, config: EncoderConfig) {
	const scene = captureScene(world);
	const sceneId = scene.id();
	const computed = store(world, Computed);
	const playback = store(world, Playback);
	// Asked before anything below binds a composition to the world.
	const ownTiming = hasOwnTiming(world, config);

	// Block invalid composition contracts before warming up assets or opening decoders.
	if (config.composition !== undefined) {
		applyCompositionToWorld(world, config.composition);
	} else if (world.get(Composition) != null) {
		assertCompositionDefinition(world.get(Composition));
	}

	let activeComposition = config.composition;
	if (config.inputProps !== undefined || config.resolveMetadata !== undefined) {
		const baseComposition = resolveWorldComposition(world, scene, activeComposition);
		activeComposition = await resolveDynamicMetadata(baseComposition, {
			inputProps: config.inputProps,
			resolveMetadata: config.resolveMetadata,
		});
		applyCompositionToWorld(world, activeComposition);
	}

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

	await warmupAssets(world, readinessOptions);

	const worldComposition = resolveWorldComposition(world, scene, activeComposition);
	// With motion blur the world runs `stride` frames to each one written.
	const { samples, stride } = world.get(MotionBlur) ?? { samples: 1, stride: 1 };
	const frameRate = worldComposition.fps / stride;
	const composition = {
		...worldComposition,
		fps: frameRate,
		durationInFrames: Math.max(1, Math.round(worldComposition.durationInFrames / stride)),
	};
	const sceneWidth = composition.width;
	const sceneHeight = composition.height;

	// Honor the scene's Workarea trait: render only the frames between
	// Workarea.start and Workarea.end instead of the full scene duration.
	const { start: workareaStart, end: workareaEnd } = encodeRange(scene, worldComposition, ownTiming);

	const totalFrames = Math.round((workareaEnd - workareaStart) / stride);
	const clock = createFrameClock({
		fps: frameRate,
		durationInFrames: totalFrames,
		workareaStartFrame: workareaStart / stride,
	});
	const playheadStartSeconds = clock.sample(0).timelineTimeSeconds;
	const duration = totalFrames * clock.frameDurationSeconds;

	// Before the two below read them: ogg is an audio container, so asking for
	// one is asking for the audio alone — and with `videoEnabled` derived
	// first, it would still have gone looking for pictures to put in it.
	if (config.format === 'ogg') {
		config.audio = { ...config.audio, enabled: true };
		config.video = { ...config.video, enabled: false };
	}

	const audioEnabled = config.audio?.enabled ?? true;
	const videoEnabled = config.video?.enabled ?? true;
	const numberOfChannels = config.audio?.numberOfChannels ?? 2;
	const sampleRate = config.audio?.sampleRate ?? 48000;
	const audioBitrate = config.audio?.bitrate ?? 128e3;
	const videoBitrate = config.video?.bitrate ?? 10e6;
	const audioCodec = config.audio?.codec ?? 'aac';
	const videoCodec = config.video?.codec ?? 'avc';
	const containerFormat = config.format ?? 'mp4';
	const resolution = config.video?.resolution ?? 1080;
	const { scale, width, height } = computeOutputSize(sceneWidth, sceneHeight, resolution);
	const frameDuration = clock.frameDurationSeconds;
	const audioFrames = Math.max(1, Math.round(duration * sampleRate));

	// Fail before anything is written: mediabunny would reject the config on
	// the first frame anyway, with a message in codec strings; this one names
	// the size the resolution setting worked out to, which is what the user
	// can change.
	if (videoEnabled) {
		const encodable = await canEncodeVideo(videoCodec, { width, height, bitrate: videoBitrate });
		assert(
			encodable,
			`This browser cannot encode ${videoCodec.toUpperCase()} at ${width}×${height}. ` +
			'Choose a lower resolution, a lower bitrate, or another codec.',
		);
	}

	const canvas = world.get(RenderSurface)?.canvas;
	assert(canvas instanceof HTMLCanvasElement, 'The capture world has no canvas to draw into');
	canvas.width = width;
	canvas.height = height;
	world.set(RenderSurface, { resolution: scale });
	const accumulator = videoEnabled && samples > 1 ? createFrameAccumulator(canvas, samples) : null;

	// Without audio a context would never render, and it would stay alive for good
	// with every node scheduled on it, decoded samples included.
	const offlineAudioCtx = audioEnabled
		? new OfflineAudioContext(numberOfChannels, audioFrames, sampleRate)
		: null;
	world.set(AudioEngine, { context: offlineAudioCtx });

	setActive(world, scene);

	computed.localTimeInSeconds[sceneId] = playheadStartSeconds;
	computed.localTime[sceneId] = workareaStart;
	playback.playing[sceneId] = true;
	playback.loop[sceneId] = false;
	playback.speed[sceneId] = 1;
	// Anchor audio scheduling: context starts at t=0 but the playhead starts at
	// playheadStartSeconds, so audioDelay = -playheadStartSeconds shifts each
	// entity's scheduled audio back into the encoded window.
	if (!scene.has(AudioPlayback)) scene.add(AudioPlayback);
	const audioPlayback = store(world, AudioPlayback);
	audioPlayback.contextOffsetInSeconds[sceneId] = 0;
	audioPlayback.timelineOffsetInSeconds[sceneId] = playheadStartSeconds;

	// Set up mediabunny output
	const aac = audioEnabled && audioCodec === 'aac' && (containerFormat === 'mp4' || containerFormat === 'mov')
		? await createAacExport({ bitrate: audioBitrate, numberOfChannels, sampleRate }, audioFrames)
		: undefined;
	const buffer = await TargetBuffer.create(config.target, !!aac);
	const format = await createOutputFormat(buffer, config.format, aac && ((data, position) => {
		buffer.replaceTrailingMovie(trimAacMovie(data, aac.edit()), position);
	}));
	const output = new Output({ format, target: buffer.target });

	if (config.comment) {
		output.setMetadataTags({ comment: config.comment });
	}

	const audioSource = new AudioSampleSource({
		codec: audioCodec,
		bitrate: audioBitrate,
	});

	const sceneFills = childrenOf(world, scene).filter(c => c.has(Paint) && !c.has(Geometry));

	const videoSource = new CanvasSource(canvas, {
		codec: videoCodec,
		bitrate: videoBitrate,
		latencyMode: 'quality',
		alpha: containerFormat === 'webm' && !sceneFills.length
			? 'keep'
			: 'discard',
	});

	if (audioEnabled) {
		output.addAudioTrack(aac?.track ?? audioSource);
	}

	if (videoEnabled) {
		output.addVideoTrack(videoSource);
	}

	const audioClock = offlineAudioCtx && createAudioClock(offlineAudioCtx);
	let sinkNode: AudioWorkletNode | null = null;

	if (offlineAudioCtx) {
		// Audio worklet streams render-quantum chunks back to the main thread so
		// we can hand them to mediabunny in step with the visual frame loop.
		await loadAudioWorklet(offlineAudioCtx.audioWorklet);

		sinkNode = new AudioWorkletNode(offlineAudioCtx, 'sink', {
			channelCount: numberOfChannels,
			channelCountMode: 'explicit',
			numberOfInputs: 1,
			numberOfOutputs: 1,
			outputChannelCount: [numberOfChannels],
			processorOptions: { frames: audioFrames },
		});

		const mixNode = offlineAudioCtx.createGain();
		mixNode.connect(sinkNode);
		sinkNode.connect(offlineAudioCtx.destination);

		// connect the scene bus to the mix node
		const sceneBus = new AudioBus(world, scene);
		scene.add(AudioBusHandle);
		scene.set(AudioBusHandle, sceneBus);
		sceneBus.connect(mixNode);

		sinkNode.port.onmessage = onAudioChunk;
	}

	let sampleIndex = 0;
	let audioSourcePromise = Promise.resolve();
	let audioError: unknown;

	const allAudioReceived = Promise.withResolvers<void>();

	function onAudioChunk(event: MessageEvent) {
		if (output?.state === 'canceled') {
			return;
		}

		const planarBuffer = event.data as Float32Array;

		if (planarBuffer.length === 0) {
			allAudioReceived.resolve();
			return;
		}

		const sampleCount = planarBuffer.length / numberOfChannels;

		const timestamp = sampleIndex / sampleRate;
		sampleIndex += sampleCount;
		audioSourcePromise = audioSourcePromise.then(async () => {
			if (audioError || output.state === 'canceled' || canceled) return;
			const audioSample = new AudioSample({
				data: planarBuffer, format: 'f32-planar', numberOfChannels, sampleRate, timestamp,
			});
			try {
				await (aac ?? audioSource).add(audioSample);
			} finally {
				audioSample.close();
			}
		}).catch(error => { audioError = error; });
	}

	const progressQueue = createProgressQueue(config.onProgress);
	// Progress is user-interface telemetry, not part of the frame contract. Sending
	// one async update per frame makes fast renders spend time queueing and draining
	// callbacks, and can retain a growing FIFO when the UI is slower than the
	// encoder. Keep at most one running update per percent or 100 ms, whichever is
	// more frequent, while preserving terminal events.
	const progressStep = Math.max(1, Math.ceil(totalFrames / 100));
	let lastProgressFrame = -1;
	let lastProgressAt = 0;
	let renderStartedAt = 0;
	const reportProgress = (completed: number, status: RenderStatus) => {
		if (!config.onProgress) return;
		const now = performance.now();
		const terminal = status !== 'running';
		if (!terminal
			&& completed !== 0
			&& completed - lastProgressFrame < progressStep
			&& now - lastProgressAt < 100) return;
		lastProgressFrame = completed;
		lastProgressAt = now;
		progressQueue.push(createProgressEvent(completed, totalFrames, status, renderStartedAt));
	};

	const buildAndEmitManifest = async (
		status: RenderStatus,
		framesRendered: number,
		sizeBytes: number | null,
		errors: RenderManifestError[] = [],
	) => {
		const manifest = createRenderManifest({
			composition,
			output: {
				format: containerFormat,
				codec: videoEnabled ? videoCodec : audioEnabled ? audioCodec : null,
				width,
				height,
				fps: frameRate,
				framesRendered,
				status,
				path: null,
				sizeBytes,
			},
			errors,
		});
		await config.onManifest?.(manifest);
		return manifest;
	};

	let canceled = abortController.signal.aborted;
	const cancel = () => {
		canceled = true;
		abortController.abort();
	};

	const render = async (): Promise<ExportResult> => {
		let completedFrames = 0;
		const start = performance.now();
		renderStartedAt = start;
		lastProgressFrame = -1;
		lastProgressAt = 0;

		try {
			await output.start();
			await aac?.start();

			for (let frame = 0; frame < totalFrames; frame++) {
				if (canceled || abortController.signal.aborted) {
					await buffer.abortEdit().catch(() => {});
					await output.cancel().catch(() => {});
					reportProgress(completedFrames, 'cancelled');
					await progressQueue.flush();
					const manifest = await buildAndEmitManifest('cancelled', completedFrames, null);
					return { type: 'canceled', status: 'cancelled', manifest };
				}

				const timestamp = clock.sample(frame).compositionTimeSeconds;

				for (let subframe = 0; subframe < samples; subframe++) {
					// advancePlayhead is a no-op in offline mode; the encoder owns the
					// playhead and applies the canonical frame clock before each tick.
					applyFrameClockToWorld(world, sceneId, frame * stride + subframe, workareaStart);
					// Sound is scheduled once per frame written: every call decodes further ahead.
					if (subframe === 1) world.add(Silent);

					assetSystem(world);
					playbackSystem(world);
					if (hasPendingReadiness(world)) {
						await resolverSystem(world, readinessOptions);
					}
					motionSystem(world);
					// May be changed by a system
					normalizeSceneTransform(world, sceneId);

					if (videoEnabled) {
						// only visual systems
						transformSystem(world);
						renderSystem(world);
						accumulator?.add();
					}
				}
				accumulator?.flush();
				if (samples > 1) world.remove(Silent);

				if (videoEnabled) {
					await videoSource.add(timestamp, frameDuration);
				}

				if (audioClock) {
					await audioSourcePromise;
					if (audioError) throw audioError;
					await audioClock.advance(timestamp);
				}

				completedFrames = frame + 1;
				reportProgress(completedFrames, 'running');
			}

			console.info(
				`Encoded frames at ${((totalFrames * 1000) / (performance.now() - start)).toFixed(2)}FPS`
			);

			if (audioClock) {
				await audioClock.finish();

				sinkNode?.port.postMessage(null);
				await allAudioReceived.promise;
				await audioSourcePromise;
				if (canceled || abortController.signal.aborted) {
					throw abortController.signal.reason ?? new Error('Export canceled');
				}
				if (audioError) throw audioError;
				if (sampleIndex !== audioFrames) throw new Error('Offline audio did not render the full workarea');
				await aac?.finish();
			}

			console.info('Finalizing file');

			await output.finalize();

			console.info('Export complete');

			reportProgress(totalFrames, 'completed');
			await progressQueue.flush();
			const data = await buffer.close(containerFormat);
			const manifest = await buildAndEmitManifest('completed', completedFrames, data?.size ?? null);

			return {
				type: 'success',
				data,
				manifest,
			};
		} catch (e) {
			await buffer.abortEdit().catch(() => {});
			await aac?.cancel().catch(() => {});
			await output.cancel().catch(() => {});
			if (canceled || abortController.signal.aborted || isReadinessCancelledError(e)) {
				reportProgress(completedFrames, 'cancelled');
				await progressQueue.flush();
				const manifest = await buildAndEmitManifest('cancelled', completedFrames, null);
				return { type: 'canceled', status: 'cancelled', manifest };
			}
			const error = e instanceof Error ? e : new Error('Unknown error');
			reportProgress(completedFrames, 'failed');
			await progressQueue.flush();
			const manifest = await buildAndEmitManifest('failed', completedFrames, null, [
				{ code: error.name || 'RENDER_ERROR', message: error.message },
			]);
			return {
				type: 'error',
				error,
				manifest,
			};
		} finally {
			await aac?.cancel().catch(() => {});
			cleanupSignal?.();
			if (sinkNode) {
				// An open port keeps the node alive, and with it the whole context.
				sinkNode.port.onmessage = null;
				sinkNode.port.close();
				sinkNode.disconnect();
			}
			await audioClock?.release().catch(() => {});
		}
	};

	return {
		render,
		cancel,
	};
}

async function loadAudioWorklet(worklet: AudioWorklet): Promise<void> {
	// Vite emits the module beside the renderer assets, including in packaged desktop builds.
	if ((import.meta as ImportMeta & { env?: unknown }).env && !import.meta.url.startsWith('file:')) {
		await worklet.addModule(new URL('./audio-worklet.js?no-inline', import.meta.url).href);
		return;
	}

	// Keep the existing loader for Electron's packaged file origin and standalone bundles.
	const { registerSink } = await import('./audio-worklet.js');
	const url = URL.createObjectURL(new Blob([`(${registerSink.toString()})()`], { type: 'application/javascript' }));
	try {
		await worklet.addModule(url);
	} finally {
		URL.revokeObjectURL(url);
	}
}

export function normalizeSceneTransform(world: World, sceneId: number): void {
	const position = store(world, Position);
	const offset = store(world, Offset);
	const rotation = store(world, Rotation);
	const scaleStore = store(world, Scale);
	const skew = store(world, Skew);
	position.x[sceneId] = 0;
	position.y[sceneId] = 0;
	offset.x[sceneId] = 0;
	offset.y[sceneId] = 0;
	rotation.value[sceneId] = 0;
	scaleStore.x[sceneId] = 1;
	scaleStore.y[sceneId] = 1;
	skew.x[sceneId] = 0;
	skew.y[sceneId] = 0;
	const computed = store(world, Computed);
	computed.positionX[sceneId] = 0;
	computed.positionY[sceneId] = 0;
	computed.offsetX[sceneId] = 0;
	computed.offsetY[sceneId] = 0;
	computed.rotation[sceneId] = 0;
	computed.scaleX[sceneId] = 1;
	computed.scaleY[sceneId] = 1;
	computed.skewX[sceneId] = 0;
	computed.skewY[sceneId] = 0;
}

/**
 * Runs the asset system until it has nothing left in flight: each pass can
 * start resolutions the previous one's answers asked for (a modifier chain,
 * a transcript that waits for the scene's own sources to land). Bounded, so
 * a source that keeps re-requesting cannot hold an export open forever.
 */
export async function warmupAssets(
	world: World,
	options?: WaitUntilReadyOptions,
): Promise<void> {
	for (let pass = 0; pass < 16; pass++) {
		assetSystem(world);
		const hasPromises = Boolean(world.get(FramePromises)?.list?.some((promise) => promise !== null));
		const hasPendingBarriers = Boolean(world.get(Readiness)?.hasPending());
		if (!hasPromises && !hasPendingBarriers) return;
		await resolverSystem(world, options);
	}
}

export async function resolverSystem(
	world: World,
	options?: WaitUntilReadyOptions,
) {
	if (!hasPendingReadiness(world)) return;
	await awaitWorldReadiness(world, options);
}

/** Avoid an async readiness round-trip when a frame has no pending decoders. */
function hasPendingReadiness(world: World): boolean {
	const promises = world.get(FramePromises)?.list;
	if (promises?.some((promise) => promise !== null)) return true;

	const readiness = world.get(Readiness);
	return Boolean(readiness?.hasPending() || readiness?.getFailures().length);
}

