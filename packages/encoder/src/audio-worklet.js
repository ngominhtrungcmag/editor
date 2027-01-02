/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function registerSink() {
	// Keep this inside registerSink: the standalone loader serializes this function.
	const batchFrames = 2048;
	class SinkProcessor extends AudioWorkletProcessor {
		constructor({ processorOptions }) {
			super();
			this.remaining = processorOptions.frames;
			this.batch = null;
			this.capacity = 0;
			this.filled = 0;

			this.port.onmessage = () => {
				this.port.postMessage(new Float32Array(0));
			};
		}

		process(inputs, outputs) {
			if (this.remaining === 0) return false;
			const input = inputs[0] ?? [];
			const output = outputs[0];
			const frames = Math.min(this.remaining, output[0].length);

			for (let offset = 0; offset < frames;) {
				if (!this.batch) {
					// The final batch has a shorter channel stride, with no padding.
					this.capacity = Math.min(batchFrames, this.remaining);
					this.batch = new Float32Array(this.capacity * output.length);
					this.filled = 0;
				}

				const take = Math.min(frames - offset, this.capacity - this.filled);
				for (let channel = 0; channel < Math.min(input.length, output.length); channel++) {
					this.batch.set(input[channel].subarray(offset, offset + take), channel * this.capacity + this.filled);
				}
				offset += take;
				this.filled += take;
				this.remaining -= take;

				if (this.filled === this.capacity) {
					this.port.postMessage(this.batch, [this.batch.buffer]);
					this.batch = null;
				}
			}

			return true;
		}
	}

	registerProcessor('sink', SinkProcessor);
}

if (typeof registerProcessor === 'function') registerSink();
