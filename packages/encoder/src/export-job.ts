/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

type Rect = Readonly<{ x: number; y: number; width: number; height: number }>;

type ResolvedFrame = Readonly<{
	sourceTimeUs: number;
	crop: Rect;
	overlay: Readonly<{ transform: Rect; color: string; opacity: number }>;
}>;

type ExportJob = Readonly<{
	version: 1;
	irVersion: 1;
	revision: string;
	seed: number;
	range: Readonly<{ startFrame: number; endFrame: number }>;
	fps: Readonly<{ numerator: number; denominator: number }>;
	output: Readonly<{ container: 'mp4'; video: 'avc'; audio: 'aac'; width: number; height: number }>;
	scene: Readonly<{
		kind: 'footage-overlay';
		colorSpace: 'srgb';
		alpha: 'opaque';
		fonts: readonly [];
		footage: Readonly<{ sha256: string; width: number; height: number; durationUs: number }>;
		audio: Readonly<{ sha256: string; sampleRate: 48000; channels: 2; sampleCount: number }>;
		frames: readonly ResolvedFrame[];
	}>;
}>;

const unsupportedScenes = ['html', 'three', 'custom-shader', 'arbitrary-composition', 'unresolved-animation', 'text'] as const;
type UnsupportedScene = typeof unsupportedScenes[number];
type Unsupported = Readonly<{ kind: 'unsupported'; reason: UnsupportedScene }>;
type ExportJobInput = Omit<ExportJob, 'scene'> & { scene: Omit<ExportJob['scene'], 'frames'> };

type FrameResolver = (absoluteFrame: number) => ResolvedFrame | Unsupported;

const malformed = Object.freeze({ kind: 'invalid', reason: 'malformed' } as const);

type Preflight =
	| { kind: 'pilot'; job: ExportJob }
	| { kind: 'fallback'; reason: UnsupportedScene | 'output' | 'frame-limit' }
	| { kind: 'invalid'; reason: 'malformed' | 'version' | 'stale' };

// Copy plain data before checking it. Read descriptors so a getter cannot supply a value.
function copyData(value: unknown, depth = 0): unknown {
	// The deepest v1 value is a coordinate in a frame's overlay transform.
	if (depth > 6) throw new TypeError();
	if (typeof value === 'string' || typeof value === 'number') return value;
	if (typeof value !== 'object' || value === null) throw new TypeError();

	const array = Array.isArray(value);
	const prototype = Object.getPrototypeOf(value);
	if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) throw new TypeError();
	const descriptors = Object.getOwnPropertyDescriptors(value);
	const length = array ? descriptors.length.value : undefined;
	if (array) delete descriptors.length;
	const keys = Reflect.ownKeys(descriptors);
	if (array && keys.length !== length) throw new TypeError();
	const entries = keys.map((key, index) => {
		if (typeof key !== 'string' || (array && key !== String(index))) throw new TypeError();
		const descriptor = descriptors[key];
		if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError();
		return [key, copyData(descriptor.value, depth + 1)] as const;
	});
	return Object.freeze(array ? entries.map(([, item]) => item) : Object.fromEntries(entries));
}

function fields<Key extends string>(value: unknown, ...keys: Key[]): value is Record<Key, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		&& Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function integer(value: unknown, min = 0): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function frameRange(value: unknown): value is ExportJob['range'] {
	return fields(value, 'startFrame', 'endFrame') && integer(value.startFrame)
		&& integer(value.endFrame, value.startFrame + 1);
}

function sha256(value: unknown): value is string {
	return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/.test(value);
}

function rect(value: unknown, width: number, height: number): boolean {
	return fields(value, 'x', 'y', 'width', 'height')
		&& integer(value.x) && integer(value.y) && integer(value.width, 1) && integer(value.height, 1)
		&& value.width <= width - value.x && value.height <= height - value.y;
}

function readObservation(value: unknown) {
	const snapshot = copyData(value);
	if (fields(snapshot, 'revision', 'footageSha256', 'audioSha256')
		&& sha256(snapshot.revision) && sha256(snapshot.footageSha256) && sha256(snapshot.audioSha256)) return snapshot;
}

/** Checks the entire resolved job before an executor could receive it. Observations come from the scoped host. */
export function buildExportJob(candidate: unknown, observed: unknown): Preflight {
	try {
		return preflightExportJob(copyData(candidate), observed);
	} catch {
		return malformed;
	}
}

function preflightExportJob(candidate: unknown, observed: unknown, resolveFrame?: FrameResolver): Preflight {
	const observation = readObservation(observed);
	if (!fields(candidate, 'version', 'irVersion', 'revision', 'seed', 'range', 'fps', 'output', 'scene')
		|| !sha256(candidate.revision) || !integer(candidate.seed) || !observation) return malformed;
	if (candidate.version !== 1 || candidate.irVersion !== 1) return { kind: 'invalid', reason: 'version' };
	if (candidate.revision !== observation.revision) return { kind: 'invalid', reason: 'stale' };

	const { range, fps, output, scene } = candidate;
	if (!frameRange(range)
		|| !fields(fps, 'numerator', 'denominator') || !integer(fps.numerator, 1) || !integer(fps.denominator, 1)
		|| !fields(output, 'container', 'video', 'audio', 'width', 'height')
		|| !integer(output.width, 2) || !integer(output.height, 2)
		|| typeof output.container !== 'string' || typeof output.video !== 'string' || typeof output.audio !== 'string') return malformed;

	if (fields(scene, 'kind', 'reason') && scene.kind === 'unsupported') {
		const reason = unsupportedScenes.find((feature) => feature === scene.reason);
		return reason ? { kind: 'fallback', reason } : malformed;
	}
	const frameCount = range.endFrame - range.startFrame;
	if (!fields(scene, 'kind', 'colorSpace', 'alpha', 'fonts', 'footage', 'audio', 'frames')
		|| scene.kind !== 'footage-overlay' || scene.colorSpace !== 'srgb' || scene.alpha !== 'opaque'
		|| !Array.isArray(scene.fonts) || scene.fonts.length !== 0
		|| !Array.isArray(scene.frames) || (!resolveFrame && scene.frames.length !== frameCount)) return malformed;

	const { footage, audio } = scene;
	let frames = scene.frames;
	const { width, height } = output;
	if (!fields(footage, 'sha256', 'width', 'height', 'durationUs') || !sha256(footage.sha256)
		|| !integer(footage.width, 1) || !integer(footage.height, 1) || !integer(footage.durationUs, 1)
		|| !fields(audio, 'sha256', 'sampleRate', 'channels', 'sampleCount') || !sha256(audio.sha256)
		|| audio.sampleRate !== 48000 || audio.channels !== 2 || !integer(audio.sampleCount, 1)) return malformed;
	if (footage.sha256 !== observation.footageSha256 || audio.sha256 !== observation.audioSha256) {
		return { kind: 'invalid', reason: 'stale' };
	}
	// Round up once at the end of the half-open output interval.
	const samples = BigInt(frameCount) * BigInt(fps.denominator) * BigInt(audio.sampleRate);
	const rate = BigInt(fps.numerator);
	if (BigInt(audio.sampleCount) !== (samples + rate - 1n) / rate) return malformed;

	// MP4 video sample entries store width and height as unsigned 16-bit integers.
	const unsupportedOutput = output.container !== 'mp4' || output.video !== 'avc' || output.audio !== 'aac'
		|| width > 65_535 || height > 65_535 || width % 2 || height % 2;
	const { width: sourceWidth, height: sourceHeight, durationUs } = footage;
	function validFrame(frame: unknown): boolean {
		if (!fields(frame, 'sourceTimeUs', 'crop', 'overlay') || !integer(frame.sourceTimeUs)
			|| frame.sourceTimeUs >= durationUs || !rect(frame.crop, sourceWidth, sourceHeight)) return false;
		const { overlay } = frame;
		return fields(overlay, 'transform', 'color', 'opacity') && rect(overlay.transform, width, height)
			&& typeof overlay.color === 'string' && /^#[a-f\d]{6}$/i.test(overlay.color) && overlay.color.length === 7
			&& typeof overlay.opacity === 'number' && overlay.opacity >= 0 && overlay.opacity <= 1;
	}

	if (resolveFrame) {
		if (unsupportedOutput) return { kind: 'fallback', reason: 'output' };
		// Bound synchronous work and the number of frame objects retained by the pilot.
		if (frameCount > 3600) return { kind: 'fallback', reason: 'frame-limit' };

		let unsupported: UnsupportedScene | undefined;
		frames = [];
		for (let frame = range.startFrame; frame < range.endFrame; frame++) {
			const sample = copyData(resolveFrame(frame), 3);
			if (fields(sample, 'kind', 'reason') && sample.kind === 'unsupported') {
				unsupported = unsupportedScenes.find((feature) => feature === sample.reason);
				if (!unsupported) return malformed;
				break;
			}
			if (!validFrame(sample)) return malformed;
			frames.push(sample);
		}

		const latest = readObservation(observed);
		if (!latest) return malformed;
		if (latest.revision !== observation.revision || latest.footageSha256 !== observation.footageSha256
			|| latest.audioSha256 !== observation.audioSha256) return { kind: 'invalid', reason: 'stale' };
		if (unsupported) return { kind: 'fallback', reason: unsupported };
	} else if (!frames.every(validFrame)) return malformed;

	if (unsupportedOutput) return { kind: 'fallback', reason: 'output' };
	if (resolveFrame) {
		candidate = Object.freeze({ ...candidate, scene: Object.freeze({ ...scene, frames: Object.freeze(frames) }) });
	}
	return { kind: 'pilot', job: candidate as ExportJob };
}

/** Samples the host resolver over the absolute, half-open workarea. */
export function resolveExportJob(input: ExportJobInput, observed: unknown, resolveFrame: FrameResolver): Preflight {
	try {
		const snapshot = copyData(input);
		if (!fields(snapshot, 'version', 'irVersion', 'revision', 'seed', 'range', 'fps', 'output', 'scene')
			|| !fields(snapshot.scene, 'kind', 'colorSpace', 'alpha', 'fonts', 'footage', 'audio')) return malformed;
		return preflightExportJob({ ...snapshot, scene: { ...snapshot.scene, frames: [] } }, observed, resolveFrame);
	} catch {
		return malformed;
	}
}
