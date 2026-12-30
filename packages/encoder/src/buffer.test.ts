/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { EncodedAudioPacketSource, EncodedPacket, Mp4OutputFormat, Output } from 'mediabunny';
import type { StreamTargetChunk } from 'mediabunny';
import { TargetBuffer } from './buffer';

function fileTarget() {
	const writes: StreamTargetChunk[] = [];
	const close = vi.fn();
	const abort = vi.fn();
	const file = {
		async createWritable() {
			return new WritableStream<StreamTargetChunk>({ write: chunk => void writes.push(chunk), close, abort });
		},
	};
	return { file, writes, close, abort };
}

it('writes the rewritten trailing movie at its original position before committing the file', async () => {
	const { file, writes, close, abort } = fileTarget();
	const buffer = await TargetBuffer.create(file, true);
	const replacement = Uint8Array.of(9, 8, 7);
	let moviePosition: number;
	const format = new Mp4OutputFormat({ fastStart: false, onMoov(data, position) {
		moviePosition = position;
		buffer.replaceTrailingMovie(new Uint8Array([...data, ...replacement]), position);
	} });
	const output = new Output({ format, target: buffer.target });
	const source = new EncodedAudioPacketSource('aac');
	output.addAudioTrack(source);
	await output.start();
	await source.add(new EncodedPacket(Uint8Array.of(1, 2), 'key', 0, 1024 / 48000), {
		decoderConfig: { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: Uint8Array.of(0x11, 0x90) },
	});
	await output.finalize();
	expect(writes.at(-1)?.position).toBe(moviePosition!);
	expect(writes.at(-1)?.data.slice(-3)).toEqual(replacement);
	expect(close).toHaveBeenCalledOnce();
	expect(abort).not.toHaveBeenCalled();
});

it('does not commit a partial edited export when canceled', async () => {
	const { file, close, abort } = fileTarget();
	const buffer = await TargetBuffer.create(file, true);
	const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: buffer.target });
	output.addAudioTrack(new EncodedAudioPacketSource('aac'));
	await output.start();
	await buffer.abortEdit();
	await output.cancel();
	expect(close).not.toHaveBeenCalled();
	expect(abort).toHaveBeenCalledOnce();
});
