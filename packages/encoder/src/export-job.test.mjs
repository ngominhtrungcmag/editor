/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildExportJob, resolveExportJob } from './export-job.ts';

const observed = { revision: '1'.repeat(64), footageSha256: '2'.repeat(64), audioSha256: '3'.repeat(64) };

function pilot() {
	return {
		version: 1,
		irVersion: 1,
		revision: observed.revision,
		seed: 42,
		range: { startFrame: 12, endFrame: 14 },
		fps: { numerator: 30000, denominator: 1001 },
		output: { container: 'mp4', video: 'avc', audio: 'aac', width: 1280, height: 720 },
		scene: {
			kind: 'footage-overlay',
			colorSpace: 'srgb',
			alpha: 'opaque',
			fonts: [],
			footage: { sha256: observed.footageSha256, width: 1280, height: 720, durationUs: 1_000_000 },
			audio: { sha256: observed.audioSha256, sampleRate: 48000, channels: 2, sampleCount: 3204 },
			frames: [400_400, 433_767].map((sourceTimeUs) => ({
				sourceTimeUs,
				crop: { x: 0, y: 0, width: 1280, height: 720 },
				overlay: { transform: { x: 40, y: 40, width: 160, height: 80 }, color: '#ff00ff', opacity: 0.5 },
			})),
		},
	};
}

function unresolvedPilot() {
	const { scene: { frames, ...scene }, ...input } = pilot();
	return { input: { ...input, scene }, frames };
}

test('samples absolute workarea frames in order and snapshots reused resolver data', () => {
	const { input, frames } = unresolvedPilot();
	const calls = [];
	const sample = frames[0];
	const result = resolveExportJob(input, observed, (frame) => {
		calls.push(frame);
		sample.sourceTimeUs = frame === 12 ? 400_400 : 433_767;
		sample.overlay.transform.x = frame;
		input.range.endFrame = 12;
		return sample;
	});
	sample.overlay.transform.x = 0;
	assert.deepEqual(calls, [12, 13]);
	assert.equal(result.kind, 'pilot');
	assert.deepEqual(result.job.range, { startFrame: 12, endFrame: 14 });
	assert.deepEqual(result.job.scene.frames.map(({ sourceTimeUs, overlay }) => [sourceTimeUs, overlay.transform.x]), [
		[400_400, 12], [433_767, 13],
	]);
});

test('drops the whole pilot when a later frame contains an unsupported element', () => {
	const { input, frames } = unresolvedPilot();
	input.range.endFrame = 15;
	input.scene.audio.sampleCount = 4805;
	const calls = [];
	const result = resolveExportJob(input, observed, (frame) => {
		calls.push(frame);
		return frame === 12 ? frames[0] : { kind: 'unsupported', reason: 'three' };
	});
	assert.deepEqual(calls, [12, 13]);
	assert.deepEqual(result, { kind: 'fallback', reason: 'three' });
});

test('rejects a malformed frame before sampling a later unsupported frame', () => {
	const { input, frames } = unresolvedPilot();
	frames[0].sourceTimeUs = input.scene.footage.durationUs;
	const calls = [];
	const result = resolveExportJob(input, observed, (frame) => {
		calls.push(frame);
		return frame === 12 ? frames[0] : { kind: 'unsupported', reason: 'html' };
	});
	assert.deepEqual(result, { kind: 'invalid', reason: 'malformed' });
	assert.deepEqual(calls, [12]);
});

test('checks the observed revision and media hashes even when sampling falls back', () => {
	for (const key of Object.keys(observed)) {
		const { input, frames } = unresolvedPilot();
		for (const unsupported of [false, true]) {
			const observation = { ...observed };
			const result = resolveExportJob(input, observation, (frame) => {
				observation[key] = '4'.repeat(64);
				return unsupported ? { kind: 'unsupported', reason: 'html' } : frames[frame - 12];
			});
			assert.deepEqual(result, { kind: 'invalid', reason: 'stale' }, key);
		}
	}
});

test('preflights metadata and the frame budget before calling the resolver', () => {
	const malformed = { kind: 'invalid', reason: 'malformed' };
	const { input, frames } = unresolvedPilot();
	const longRange = { startFrame: 12, endFrame: 3613 };
	for (const [candidate, observation, expected] of [
		[{ ...input, version: 2 }, observed, { kind: 'invalid', reason: 'version' }],
		[{ ...input, fps: { ...input.fps, denominator: 0 } }, observed, malformed],
		[{ ...input, output: { ...input.output, width: 0 } }, observed, malformed],
		[{ ...input, output: { ...input.output, container: 'webm' } }, observed, { kind: 'fallback', reason: 'output' }],
		[{ ...input, scene: { ...input.scene, footage: { ...input.scene.footage, durationUs: 0 } } }, observed, malformed],
		[{ ...input, scene: { ...input.scene, audio: { ...input.scene.audio, sampleCount: 1 } } }, observed, malformed],
		[input, { ...observed, audioSha256: 'invalid' }, malformed],
		...Object.keys(observed).map((key) => [input, { ...observed, [key]: '4'.repeat(64) }, { kind: 'invalid', reason: 'stale' }]),
		[{ ...input, range: longRange, scene: { ...input.scene, audio: { ...input.scene.audio, sampleCount: 5_767_362 } } },
			observed, { kind: 'fallback', reason: 'frame-limit' }],
	]) {
		let calls = 0;
		assert.deepEqual(resolveExportJob(candidate, observation, () => {
			calls++;
			return frames[0];
		}), expected);
		assert.equal(calls, 0);
	}
});

test('rejects invalid workareas before sampling and rejects invalid resolver data', () => {
	const malformed = { kind: 'invalid', reason: 'malformed' };
	const { input } = unresolvedPilot();
	for (const [startFrame, endFrame] of [[-1, 14], [12, 12], [12, 11], [12.5, 14], [12, Infinity], [0, 2 ** 32]]) {
		let calls = 0;
		assert.deepEqual(resolveExportJob({ ...input, range: { startFrame, endFrame } }, observed, () => calls++), malformed);
		assert.equal(calls, 0);
	}
	assert.deepEqual(resolveExportJob(input, observed, () => ({ callback() {} })), malformed);
	assert.deepEqual(resolveExportJob(input, observed, () => { throw new Error(); }), malformed);
});

test('accepts a complete pilot and takes a deeply immutable data snapshot', () => {
	const candidate = pilot();
	const result = buildExportJob(candidate, observed);
	assert.equal(result.kind, 'pilot');
	assert.deepEqual(result.job, candidate);
	assert.deepEqual(JSON.parse(JSON.stringify(result.job)), candidate);
	candidate.scene.frames[0].overlay.transform.x = 0;
	candidate.scene.frames.pop();
	candidate.scene.audio.sha256 = '4'.repeat(64);
	assert.deepEqual(result.job, pilot());
	assert.throws(() => { result.job.scene.frames[0].overlay.transform.x = 0; }, TypeError);
	assert.throws(() => { result.job.scene.frames.pop(); }, TypeError);
});

test('returns whole-scene fallback without a job for unsupported features or output', () => {
	for (const reason of ['html', 'three', 'custom-shader', 'arbitrary-composition', 'unresolved-animation', 'text']) {
		assert.deepEqual(buildExportJob({ ...pilot(), scene: { kind: 'unsupported', reason } }, observed), {
			kind: 'fallback', reason,
		});
	}
	const candidate = pilot();
	candidate.output.container = 'webm';
	assert.deepEqual(buildExportJob(candidate, observed), { kind: 'fallback', reason: 'output' });
	candidate.scene.frames[1].overlay.opacity = 2;
	assert.deepEqual(buildExportJob(candidate, observed), { kind: 'invalid', reason: 'malformed' });
});

test('requires output dimensions to fit MP4 video sample entries on both axes', () => {
	for (const axis of ['width', 'height']) {
		const candidate = pilot();
		candidate.output[axis] = 65_534;
		assert.equal(buildExportJob(candidate, observed).kind, 'pilot', axis);
		candidate.output[axis] = 65_536;
		assert.deepEqual(buildExportJob(candidate, observed), { kind: 'fallback', reason: 'output' }, axis);
	}
});

test('rejects unsupported job and IR versions and stale revision or media hashes', () => {
	for (const key of ['version', 'irVersion']) {
		assert.deepEqual(buildExportJob({ ...pilot(), [key]: 2 }, observed), { kind: 'invalid', reason: 'version' });
	}
	for (const key of Object.keys(observed)) {
		assert.deepEqual(buildExportJob(pilot(), { ...observed, [key]: '4'.repeat(64) }), { kind: 'invalid', reason: 'stale' });
	}
});

test('rejects malformed data anywhere in the job without calling getters', () => {
	for (const mutate of [
		(job) => { job.fps.denominator = 0; },
		(job) => { job.range.endFrame++; },
		(job) => { job.scene.audio.sampleCount--; },
		(job) => { delete job.scene.frames[1]; },
		(job) => { job.scene.frames[1].sourceTimeUs = job.scene.footage.durationUs; },
		(job) => { job.scene.frames[1].crop.x = 1; },
		(job) => { job.scene.frames[1].overlay.opacity = NaN; },
		(job) => { job.scene.frames[1].overlay.transform.x = job.output.width; },
		(job) => { job.scene.frames[1].overlay.color = 'paint()'; },
		(job) => { job.scene.frames[1].overlay.shader = 'shader'; },
		(job) => { job.output.target = () => {}; },
		(job) => { job.scene.fonts.push('font'); },
		(job) => { job.scene.footage.sha256 = 'asset.mp4'; },
	]) {
		const candidate = pilot();
		mutate(candidate);
		assert.deepEqual(buildExportJob(candidate, observed), { kind: 'invalid', reason: 'malformed' });
	}
	const candidate = pilot();
	let read = false;
	Object.defineProperty(candidate, 'revision', { get() { read = true; } });
	assert.deepEqual(buildExportJob(candidate, observed), { kind: 'invalid', reason: 'malformed' });
	assert.equal(read, false);
});
