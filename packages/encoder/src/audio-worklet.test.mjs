/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const moduleUrl = new URL('./audio-worklet.js', import.meta.url);

// Exercise both the Vite module and the serialized Electron fallback. Detaching
// transferred buffers catches a worklet that writes to a batch after posting it.
async function withProcessor(load, onMessage, run) {
	let Sink;
	globalThis.AudioWorkletProcessor = class {
		port = { postMessage(data, transfer) {
			if (data.length) assert.equal(transfer[0], data.buffer);
			onMessage(structuredClone(data, { transfer: transfer ?? [] }));
		} };
	};
	globalThis.registerProcessor = (name, processor) => {
		assert.equal(name, 'sink');
		assert.equal(Sink, undefined);
		Sink = processor;
	};
	try {
		await load();
		run(Sink);
	} finally {
		delete globalThis.AudioWorkletProcessor;
		delete globalThis.registerProcessor;
	}
}

async function checkSink(load) {
	const messages = [];
	await withProcessor(load, data => messages.push(data), Sink => {
		const processor = new Sink({ processorOptions: { frames: 3 } });
		const output = [[new Float32Array(2), new Float32Array(2)]];
		assert.equal(processor.process([[Float32Array.of(0.25, -0.5)]], output), true);
		assert.equal(messages.length, 0);
		assert.equal(processor.process([[Float32Array.of(0.75, 9), Float32Array.of(-0.25, 8)]], output), true);
		assert.deepEqual(Array.from(messages[0]), [0.25, -0.5, 0.75, 0, 0, -0.25]);
		assert.equal(processor.process([], output), false);
		processor.port.onmessage();
		assert.deepEqual(messages.map(m => m.length), [6, 0]);
	});
}

test('the static module transfers an exact-length planar tail before its sentinel', async () => {
	await checkSink(() => import(moduleUrl));
});

test('the serialized loader preserves the same data and completion protocol', async () => {
	const { registerSink } = await import(new URL('?standalone', moduleUrl));
	await checkSink(() => runInNewContext(`(${registerSink.toString()})()`, {
		AudioWorkletProcessor: globalThis.AudioWorkletProcessor,
		registerProcessor: globalThis.registerProcessor,
	}));
});

test('PCM matches the source byte for byte across quanta, channels, missing inputs and the workarea end', async () => {
	const frames = 7_389, channels = 3;
	const expected = Array.from({ length: channels }, () => new Float32Array(frames));
	const actual = Array.from({ length: channels }, () => new Float32Array(frames));
	const received = [];
	let cursor = 0;
	await withProcessor(() => import(new URL('?pcm', moduleUrl)), data => {
		const count = data.length / channels;
		received.push(count);
		for (let c = 0; c < channels; c++) actual[c].set(data.subarray(c * count, (c + 1) * count), cursor);
		cursor += count;
	}, Sink => {
		const processor = new Sink({ processorOptions: { frames } });
		const sizes = [127, 193, 3072, 17];
		let at = 0;
		for (let i = 0; at < frames; i++) {
			const quantum = sizes[i % sizes.length];
			const output = [Array.from({ length: channels }, () => new Float32Array(quantum))];
			const input = Array.from({ length: i % (channels + 1) }, (_, c) =>
				Float32Array.from({ length: quantum }, (_, j) => ((at + j) % 251 - 125) / (c + 200)));
			for (let c = 0; c < input.length; c++) expected[c].set(input[c].subarray(0, frames - at), at);
			assert.equal(processor.process([input], output), true);
			at += quantum;
		}
		processor.port.onmessage();
	});
	assert.deepEqual(received, [2048, 2048, 2048, 1245, 0]);
	assert.equal(cursor, frames);
	for (let c = 0; c < channels; c++) {
		assert.deepEqual(Buffer.from(actual[c].buffer), Buffer.from(expected[c].buffer));
	}
});

test('60 seconds of 48 kHz stereo uses bounded messages without dropping PCM bytes', async () => {
	const frames = 60 * 48_000;
	let messages = 0, bytes = 0;
	await withProcessor(() => import(new URL('?counts', moduleUrl)), data => {
		if (!data.length) return;
		messages++;
		bytes += data.byteLength;
	}, Sink => {
		const processor = new Sink({ processorOptions: { frames } });
		const output = [[new Float32Array(128), new Float32Array(128)]];
		for (let i = 0; i < frames; i += 128) processor.process([[]], output);
		assert.equal(processor.process([[]], output), false);
	});
	assert.equal(messages, 1_407);
	assert.equal(bytes, frames * 2 * Float32Array.BYTES_PER_ELEMENT);
});
