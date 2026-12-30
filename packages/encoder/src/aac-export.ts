/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { AdtsOutputFormat, AudioSample, AudioSampleSource, EncodedAudioPacketSource, NullTarget, Output } from 'mediabunny';
import type { EncodedPacket } from 'mediabunny';

type AacSettings = { sampleRate: number; numberOfChannels: number; bitrate: number };

// Use the same encoder settings for the probe and the export. Chromium emits
// the priming PCM even when the first packet's timestamp is zero, and the
// delay is not in WebCodecs metadata. Measure the actual encoder/decoder pair.
const delays = new Map<string, Promise<number>>();

function audioEncoder(settings: AacSettings, onPacket: NonNullable<ConstructorParameters<typeof AudioSampleSource>[0]['onEncodedPacket']>) {
	const source = new AudioSampleSource({ codec: 'aac', ...settings, onEncodedPacket: onPacket });
	const output = new Output({ format: new AdtsOutputFormat(), target: new NullTarget() });
	output.addAudioTrack(source);
	return { source, output };
}

async function measureDelay(settings: AacSettings): Promise<number> {
	const { sampleRate, numberOfChannels } = settings;
	const impulse = 4096;
	const frames = impulse * 2;
	const pcm = new Float32Array(frames * numberOfChannels);
	for (let channel = 0; channel < numberOfChannels; channel++) pcm[channel * frames + impulse] = 1;
	let config: AudioDecoderConfig | undefined;
	const chunks: EncodedAudioChunk[] = [];
	const { source, output } = audioEncoder(settings, (packet, meta) => {
		config ??= meta?.decoderConfig;
		chunks.push(packet.toEncodedAudioChunk());
	});
	const input = new AudioSample({ data: pcm, format: 'f32-planar', timestamp: 0, sampleRate, numberOfChannels });
	try {
		await output.start();
		await source.add(input);
		await output.finalize();
	} finally {
		input.close();
		if (output.state === 'started') await output.cancel().catch(() => {});
	}
	if (!config || !chunks.length) throw new Error('AAC encoder did not produce a calibration packet');
	let cursor = 0;
	let peak = 0;
	let peakIndex = -1;
	let decoderError: DOMException | undefined;
	const decoder = new AudioDecoder({
		output(data) {
			try {
				const plane = new Float32Array(data.numberOfFrames);
				data.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
				for (let i = 0; i < plane.length; i++) {
					const value = Math.abs(plane[i]!);
					if (value <= peak) continue;
					peak = value;
					peakIndex = cursor + i;
				}
				cursor += plane.length;
			} finally {
				data.close();
			}
		},
		error(error) { decoderError = error; },
	});
	try {
		decoder.configure(config);
		for (const chunk of chunks) decoder.decode(chunk);
		await decoder.flush();
	} catch (error) {
		throw decoderError ?? error;
	} finally {
		if (decoder.state !== 'closed') decoder.close();
	}
	const delay = peakIndex - impulse;
	if (peak < 0.1 || delay < 0 || delay > cursor - frames) throw new Error('Could not measure AAC encoder priming');
	return delay;
}

function aacDelay(settings: AacSettings): Promise<number> {
	const key = `${settings.sampleRate}/${settings.numberOfChannels}/${settings.bitrate}`;
	let pending = delays.get(key);
	if (!pending) {
		pending = measureDelay(settings);
		delays.set(key, pending);
		void pending.catch(() => delays.delete(key));
	}
	return pending;
}

export function clipAacPacket(packet: EncodedPacket, origin: number, mediaEnd: number, sampleRate: number): EncodedPacket | null {
	const start = Math.round(packet.timestamp * sampleRate) - origin;
	const frames = Math.min(Math.round(packet.duration * sampleRate), mediaEnd - start);
	if (frames <= 0) return null;
	if (origin === 0 && frames === Math.round(packet.duration * sampleRate)) return packet;
	return packet.clone({ timestamp: start / sampleRate, duration: frames / sampleRate });
}

export async function createAacExport(settings: AacSettings, frames: number) {
	const delay = await aacDelay(settings);
	const mediaEnd = delay + frames;
	const track = new EncodedAudioPacketSource('aac');
	let origin: number | undefined;
	let end = 0;
	let packetCount = 0;
	let writing = Promise.resolve();
	let writeError: unknown;
	const { source, output } = audioEncoder(settings, (packet, meta) => {
		origin ??= Math.round(packet.timestamp * settings.sampleRate);
		const clipped = clipAacPacket(packet, origin, mediaEnd, settings.sampleRate);
		if (!clipped) return;
		end = Math.round((clipped.timestamp + clipped.duration) * settings.sampleRate);
		packetCount++;
		writing = writing.then(async () => {
			if (writeError) return;
			await track.add(clipped, meta);
		}).catch(error => { writeError = error; });
	});
	return {
		track,
		async start() { await output.start(); },
		async add(sample: AudioSample) {
			await source.add(sample);
			await writing;
			if (writeError) throw writeError;
		},
		async finish() {
			await output.finalize();
			await writing;
			if (writeError) throw writeError;
			if (end !== mediaEnd) throw new Error('AAC encoder did not cover the workarea');
		},
		async cancel() {
			if (output.state === 'started') await output.cancel();
		},
		edit: () => ({ delay, frames, packetCount, sampleRate: settings.sampleRate }),
	};
}
