/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function registerSink() {
	class SinkProcessor extends AudioWorkletProcessor {
		constructor({ processorOptions }) {
			super();
			this.remaining = processorOptions.frames;

			this.port.onmessage = () => {
				this.port.postMessage(new Float32Array(0));
			};
		}

		process(inputs, outputs) {
			if (this.remaining === 0) return false;
			const input = inputs[0];
			const output = outputs[0];
			const frames = Math.min(this.remaining, output[0].length);

			const planarBuffer = new Float32Array(output.length * frames);
			for (let channel = 0; channel < Math.min(input.length, output.length); channel++) {
				planarBuffer.set(input[channel].subarray(0, frames), channel * frames);
			}

			this.remaining -= frames;
			this.port.postMessage(planarBuffer, [planarBuffer.buffer]);

			return true;
		}
	}

	registerProcessor('sink', SinkProcessor);
}

if (typeof registerProcessor === 'function') registerSink();
