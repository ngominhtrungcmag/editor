/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type AacEdit = { delay: number; frames: number; packetCount: number; sampleRate: number };

type Box = { type: string; data: Uint8Array };

function view(bytes: Uint8Array) {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function boxes(bytes: Uint8Array): Box[] {
	const parts: Box[] = [];
	const reader = view(bytes);
	for (let offset = 0; offset < bytes.length;) {
		const size = reader.getUint32(offset);
		if (size < 8 || offset + size > bytes.length) throw new Error('Invalid movie metadata box');
		const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
		parts.push({ type, data: bytes.subarray(offset + 8, offset + size) });
		offset += size;
	}
	return parts;
}

function required(parts: Box[], type: string): Box {
	const found = parts.find(part => part.type === type);
	if (!found) throw new Error(`Missing ${type} in movie metadata`);
	return found;
}

function writeHeader(result: Uint8Array, offset: number, type: string, size: number) {
	view(result).setUint32(offset, size);
	for (let i = 0; i < 4; i++) result[offset + 4 + i] = type.charCodeAt(i);
}

function container(type: string, children: Box[]): Uint8Array<ArrayBuffer> {
	const size = children.reduce((total, child) => total + child.data.length + 8, 8);
	const result = new Uint8Array(size);
	writeHeader(result, 0, type, size);
	let offset = 8;
	for (const child of children) {
		const length = 8 + child.data.length;
		writeHeader(result, offset, child.type, length);
		result.set(child.data, offset + 8);
		offset += length;
	}
	return result;
}

function trackDuration(tkhd: Uint8Array, replacement?: number): number {
	const header = view(tkhd);
	const wide = tkhd[0] === 1;
	const offset = wide ? 28 : 20;
	if (replacement !== undefined) {
		if (wide) header.setBigUint64(offset, BigInt(replacement));
		else header.setUint32(offset, replacement);
	}
	return wide ? Number(header.getBigUint64(offset)) : header.getUint32(offset);
}

function editList(duration: number, delay: number) {
	const wide = duration > 0xffffffff;
	const edit = new Uint8Array(wide ? 28 : 20);
	const entry = view(edit);
	edit[0] = wide ? 1 : 0;
	entry.setUint32(4, 1);
	if (wide) {
		entry.setBigUint64(8, BigInt(duration));
		entry.setBigInt64(16, BigInt(delay));
	} else {
		entry.setUint32(8, duration);
		entry.setInt32(12, delay);
	}
	entry.setUint32(edit.length - 4, 65536); // media rate 1.0
	return container('edts', [{ type: 'elst', data: edit }]);
}

function addRollGroup(parts: Box[], count: number) {
	// AAC-LC needs one preceding AAC packet for decoder roll recovery. This is
	// distinct from encoder priming, whose measured length goes in the edit list.
	const description = new Uint8Array(18);
	const group = view(description);
	group.setUint32(0, 1 << 24); // version 1
	group.setUint32(4, 0x726f6c6c); // 'roll'
	group.setUint32(8, 2);
	group.setUint32(12, 1);
	group.setInt16(16, -1);
	const mapping = new Uint8Array(20);
	const entries = view(mapping);
	entries.setUint32(4, 0x726f6c6c);
	entries.setUint32(8, 1);
	entries.setUint32(12, count);
	entries.setUint32(16, 1);
	parts.push({ type: 'sgpd', data: description }, { type: 'sbgp', data: mapping });
}

/** Adds the AAC presentation window to Orbital's trailing (non-fast-start) moov.
 * See Apple's QuickTime File Format, "Representing encoder delay explicitly".
 * The media data and its chunk offsets are already final and remain untouched. */
export function trimAacMovie(bytes: Uint8Array, edit: AacEdit): Uint8Array<ArrayBuffer> {
	const movie = boxes(required(boxes(bytes), 'moov').data);
	const header = required(movie, 'mvhd');
	const movieHeader = view(header.data);
	const wide = header.data[0] === 1;
	const timescale = movieHeader.getUint32(wide ? 20 : 12);
	const duration = Math.round(edit.frames / edit.sampleRate * timescale);
	let maxDuration = 0;
	let audioTracks = 0;

	for (const track of movie.filter(part => part.type === 'trak')) {
		const trackParts = boxes(track.data);
		const tkhd = required(trackParts, 'tkhd');
		const mdia = required(trackParts, 'mdia');
		const media = boxes(mdia.data);
		if (view(required(media, 'hdlr').data).getUint32(8) === 0x736f756e) { // 'soun'
			const mdhd = required(media, 'mdhd').data;
			if (view(mdhd).getUint32(mdhd[0] === 1 ? 20 : 12) !== edit.sampleRate) {
				throw new Error('AAC media timescale does not match the rendered PCM');
			}
			const minf = required(media, 'minf');
			const mediaInfo = boxes(minf.data);
			const stbl = required(mediaInfo, 'stbl');
			const samples = boxes(stbl.data);
			addRollGroup(samples, edit.packetCount);
			stbl.data = container('stbl', samples).subarray(8);
			minf.data = container('minf', mediaInfo).subarray(8);
			mdia.data = container('mdia', media).subarray(8);
			trackDuration(tkhd.data, duration);
			const existingEdit = trackParts.find(part => part.type === 'edts');
			if (existingEdit) throw new Error('Unexpected AAC edit from the muxer');
			trackParts.splice(trackParts.indexOf(tkhd) + 1, 0, { type: 'edts', data: editList(duration, edit.delay).subarray(8) });
			track.data = container('trak', trackParts).subarray(8);
			audioTracks++;
		}
		maxDuration = Math.max(maxDuration, trackDuration(tkhd.data));
	}
	if (audioTracks !== 1) throw new Error('Expected one AAC track in the movie');
	if (wide) movieHeader.setBigUint64(24, BigInt(maxDuration));
	else movieHeader.setUint32(16, maxDuration);
	return container('moov', movie);
}
