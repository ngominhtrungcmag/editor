/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { EncodedPacket } from 'mediabunny';
import { clipAacPacket } from './aac-export';
import { trimAacMovie } from './aac-movie';

it('keeps priming payloads and the last partial packet but drops whole padding packets', () => {
	const rate = 48000;
	const mediaEnd = 2112 + 48000;
	const payload = Uint8Array.of(1, 2, 3);
	const make = (start: number) => new EncodedPacket(payload, 'key', start / rate, 1024 / rate);
	const first = make(0);
	expect(clipAacPacket(first, 0, mediaEnd, rate)).toBe(first);
	const last = clipAacPacket(make(49152), 0, mediaEnd, rate)!;
	expect(last.data).toBe(payload);
	expect(last.timestamp).toBe(49152 / rate);
	expect(last.duration).toBe(960 / rate);
	expect(clipAacPacket(make(50176), 0, mediaEnd, rate)).toBeNull();
});

it('rebases an encoder emitting a negative first packet timestamp without losing its priming payload', () => {
	const rate = 44100;
	const packet = new EncodedPacket(Uint8Array.of(42), 'key', -1024 / rate, 1024 / rate);
	const normalized = clipAacPacket(packet, -1024, 1025, rate)!;
	expect(normalized.timestamp).toBe(0);
	expect(normalized.duration).toBe(1024 / rate);
});

// The muxer reports a standalone moov. Its mdat and track sample offsets must
// be unaffected by the rewrite.
function box(type: string, ...parts: Uint8Array[]) {
	const buffer = new Uint8Array(8 + parts.reduce((size, p) => size + p.length, 0));
	new DataView(buffer.buffer).setUint32(0, buffer.length);
	buffer.set(new TextEncoder().encode(type), 4);
	let offset = 8;
	for (const part of parts) { buffer.set(part, offset); offset += part.length; }
	return buffer;
}

function words(...values: number[]) {
	const buffer = new Uint8Array(values.length * 4);
	const view = new DataView(buffer.buffer);
	values.forEach((value, i) => view.setUint32(i * 4, value));
	return buffer;
}

function field(type: string, bytes: Uint8Array, offset: number) {
	const start = new TextDecoder().decode(bytes).indexOf(type);
	expect(start).toBeGreaterThan(0);
	return new DataView(bytes.buffer, bytes.byteOffset + start + 4 + offset).getUint32(0);
}

it('writes a bounded audio edit and standard AAC roll recovery without changing media offsets', () => {
	const moov = box('moov', box('mvhd', words(0, 0, 0, 57600, 60134)), box('trak',
		box('tkhd', words(0, 0, 0, 1, 0, 60134)), box('mdia',
			box('mdhd', words(0, 0, 0, 48000, 50112)), box('hdlr', words(0, 0, 0x736f756e)),
			box('minf', box('stbl', box('stco', words(0, 1, 8352)))))));
	const edited = trimAacMovie(moov, { delay: 2112, frames: 48000, sampleRate: 48000, packetCount: 49 });
	expect(field('elst', edited, 4)).toBe(1);
	expect(field('elst', edited, 8)).toBe(57600);
	expect(field('elst', edited, 12)).toBe(2112);
	expect(field('elst', edited, 16)).toBe(65536);
	expect(field('sgpd', edited, 4)).toBe(0x726f6c6c);
	expect(field('sbgp', edited, 12)).toBe(49);
	expect(field('tkhd', edited, 20)).toBe(57600);
	expect(field('mvhd', edited, 16)).toBe(57600);
	expect(field('mdhd', edited, 16)).toBe(50112);
	expect(field('stco', edited, 8)).toBe(8352);
});
