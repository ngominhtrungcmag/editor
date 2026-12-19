/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function registerSink() {
	class SinkProcessor extends AudioWorkletProcessor {
		constructor(options) {
			super();

			this.buffer = options.processorOptions.buffer;
			this.port.onmessage = () => {
				this.port.postMessage(new Float32Array(0));
			};
		}

		process(inputs, outputs) {
			const input = inputs[0];
			const output = outputs[0];
			const renderQuantum = output[0].length;

			while (Atomics.load(this.buffer, 0) < renderQuantum);

			const planarBuffer = new Float32Array(output.length * renderQuantum);
			for (let channel = 0; channel < Math.min(input.length, output.length); channel++) {
				planarBuffer.set(input[channel], channel * renderQuantum);
			}

			this.port.postMessage(planarBuffer, [planarBuffer.buffer]);
			Atomics.sub(this.buffer, 0, renderQuantum);

			return true;
		}
	}

	registerProcessor('sink', SinkProcessor);
}

if (typeof registerProcessor === 'function') registerSink();
