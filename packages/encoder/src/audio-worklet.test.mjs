/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const moduleUrl = new URL('./audio-worklet.js', import.meta.url);

function checkSink() {
	let Sink;
	const messages = [];
	globalThis.AudioWorkletProcessor = class {
		port = { postMessage: (data, transfer) => messages.push({ data, transfer }) };
	};
	globalThis.registerProcessor = (name, processor) => {
		assert.equal(name, 'sink');
		assert.equal(Sink, undefined);
		Sink = processor;
	};

	return async (load) => {
		try {
			await load();
			const processor = new Sink({ processorOptions: { frames: 3 } });
			const input = [[Float32Array.of(0.25, -0.5)]];
			const output = [[new Float32Array(2), new Float32Array(2)]];

			assert.equal(processor.process(input, output), true);
			assert.deepEqual(Array.from(messages[0].data), [0.25, -0.5, 0, 0]);
			assert.equal(messages[0].transfer[0], messages[0].data.buffer);
			assert.equal(processor.process([[Float32Array.of(0.75, 9), Float32Array.of(-0.25, 8)]], output), true);
			assert.deepEqual(Array.from(messages[1].data), [0.75, -0.25]);
			assert.equal(processor.process(input, output), false);
			processor.port.onmessage();
			assert.equal(messages[2].data.length, 0);
		} finally {
			delete globalThis.AudioWorkletProcessor;
			delete globalThis.registerProcessor;
		}
	};
}

test('the static module registers the sink and transfers planar audio', async () => {
	await checkSink()(() => import(moduleUrl));
});

test('the standalone loader can serialize the same processor', async () => {
	const { registerSink } = await import(new URL('?standalone', moduleUrl));
	await checkSink()(() => runInNewContext(`(${registerSink.toString()})()`, {
		AudioWorkletProcessor: globalThis.AudioWorkletProcessor,
		registerProcessor: globalThis.registerProcessor,
	}));
});
