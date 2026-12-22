/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pictures the timeline draws inside clips, in the two kinds the two
 * kinds of clip need.
 *
 * A still — an image, a frames directory shown by its first frame, or a mask
 * shown by its first matte — is one picture tiled along the clip, so it is
 * decoded once per asset at whatever size the row is currently drawn at, and
 * kept until the row changes size.
 *
 * A video is a strip of its own frames, which is a decode per tile, so it
 * comes in two layers like the peaks do. The asset layer decodes a handful of
 * frames spread across the whole file, which is what any clip of it falls
 * back on; the clip layer decodes the tiles the clip actually shows, for the
 * stretch of it on screen, and re-decodes them when the zoom changes what a
 * tile is worth. Nothing here blocks a frame: a draw pass asks for what it
 * wants and draws the nearest picture that has arrived.
 *
 * Keyed by asset where two clips of the same footage would show the same
 * picture, and by clip where they would not.
 */

import { CanvasSink } from 'mediabunny';
import { getAssetFile, getVideoTrack, secondsToFrames } from '@orbital/runtime';
import { deriveThumbnail } from '@orbital/assets';

import { MAX_CLIP_HEIGHT } from './config';

import type { InputVideoTrack } from 'mediabunny';
import type { Asset, VideoAsset } from '@orbital/assets';

/** One decoded picture, and where in the source it came from (source frames). */
export type Frame = {
	timestamp: number;
	canvas: OffscreenCanvas | HTMLCanvasElement;
	/** Superseded: kept on screen only until what replaces it has decoded. */
	stale?: boolean;
};

/** A still, decoded at the size the row it is drawn in asked for. */
export type Still = {
	canvas: OffscreenCanvas;
	width: number;
	height: number;
	hash: string;
};

/** What a video clip needs this frame: the tiles of the stretch on screen. */
export type FrameRequest = {
	/** The entity id of the clip asking. */
	clip: number;
	asset: VideoAsset;
	/** How much source one tile covers, in source frames. May be fractional. */
	interval: number;
	/** Tile size in CSS pixels. */
	width: number;
	height: number;
	/** The visible stretch of the source, in source frames. */
	firstFrame: number;
	lastFrame: number;
	fps: number;
};

type AssetFrames = {
	frames: Frame[];
	decoding: boolean;
	/** True once the spread has been decoded, whatever came of it. */
	decoded: boolean;
	lastUsed: number;
};

type ClipFrames = {
	assetId: string;
	frames: Frame[];
	/** The stretch `frames` covers, in source frames. */
	start: number;
	end: number;
	request: FrameRequest | null;
	pending: FrameRequest | null;
	decoding: boolean;
	lastUsed: number;
};

/** How many frames of a video the fallback spread is made of. */
const SPREAD_COUNT = 7;
const LONG_SPREAD_COUNT = 10;

/** Over this many seconds, a file gets the longer spread. */
const LONG_DURATION = 60 * 10;

/** How many tiles either side of the visible stretch are decoded ahead. */
const TILE_MARGIN = 1;

/**
 * A timeline thumbnail is a decoded canvas, so its memory is mostly native
 * backing storage rather than JS heap. Keep the aggregate cache bounded by
 * pixels and let the least recently used records fall out first.
 */
const MAX_MEDIA_CACHE_PIXELS = 32 * 1024 * 1024;

const stills = new Map<string, Still & { lastUsed: number }>();
const stillsDecoding = new Map<string, number>();
/** Assets whose file will not decode, so the draw pass stops asking. */
const stillsFailed = new Set<string>();
const assetFrames = new Map<string, AssetFrames>();
const clipFrames = new Map<number, ClipFrames>();
let mediaGeneration = 0;
let mediaClock = 0;

function touchMedia(): number {
	return ++mediaClock;
}

function framePixels(frame: Frame): number {
	return Math.max(1, frame.canvas.width * frame.canvas.height);
}

function estimateMediaPixels(): number {
	let pixels = 0;
	for (const still of stills.values()) pixels += still.width * still.height;
	for (const record of assetFrames.values()) {
		for (const frame of record.frames) pixels += framePixels(frame);
	}
	for (const record of clipFrames.values()) {
		for (const frame of record.frames) pixels += framePixels(frame);
	}
	return pixels;
}

function cachedCanvases(): Set<Frame['canvas']> {
	const canvases = new Set<Frame['canvas']>();
	for (const still of stills.values()) canvases.add(still.canvas);
	for (const record of assetFrames.values()) {
		for (const frame of record.frames) canvases.add(frame.canvas);
	}
	for (const record of clipFrames.values()) {
		for (const frame of record.frames) canvases.add(frame.canvas);
	}
	return canvases;
}

/**
 * CanvasSink canvases are not DOM nodes in this module. Once no cache record
 * references one, zeroing its dimensions releases the native backing store
 * immediately instead of waiting for a later GC. The reference scan protects
 * split clips, which intentionally share their canvas objects.
 */
function releaseCanvas(canvas: Frame['canvas']): void {
	try {
		canvas.width = 0;
		canvas.height = 0;
	} catch {
		// A canvas supplied by a host can be detached or read-only. Dropping the
		// cache reference remains safe and lets its owner release it normally.
	}
}

function releaseCanvases(canvases: Iterable<Frame['canvas']>): void {
	const cached = cachedCanvases();
	for (const canvas of new Set(canvases)) {
		if (!cached.has(canvas)) releaseCanvas(canvas);
	}
}

function evictTimelineMedia(): void {
	let pixels = estimateMediaPixels();
	if (pixels <= MAX_MEDIA_CACHE_PIXELS) return;

	type Candidate = { lastUsed: number; evict: () => void; pixels: number; canvases: Frame['canvas'][] };
	const candidates: Candidate[] = [];

	for (const [assetId, still] of stills) {
		candidates.push({
			lastUsed: still.lastUsed,
			pixels: still.width * still.height,
			evict: () => stills.delete(assetId),
			canvases: [still.canvas],
		});
	}
	for (const [assetId, record] of assetFrames) {
		if (record.decoding) continue;
		candidates.push({
			lastUsed: record.lastUsed,
			pixels: record.frames.reduce((sum, frame) => sum + framePixels(frame), 0),
			evict: () => assetFrames.delete(assetId),
			canvases: record.frames.map((frame) => frame.canvas),
		});
	}
	for (const [clip, record] of clipFrames) {
		if (record.decoding) continue;
		candidates.push({
			lastUsed: record.lastUsed,
			pixels: record.frames.reduce((sum, frame) => sum + framePixels(frame), 0),
			evict: () => clipFrames.delete(clip),
			canvases: record.frames.map((frame) => frame.canvas),
		});
	}

	candidates.sort((a, b) => a.lastUsed - b.lastUsed);
	for (const candidate of candidates) {
		if (pixels <= MAX_MEDIA_CACHE_PIXELS) break;
		candidate.evict();
		releaseCanvases(candidate.canvases);
		pixels -= candidate.pixels;
	}
}

function isCurrent(generation: number): boolean {
	return generation === mediaGeneration;
}

// ---------------------------------------------------------------------------
// Stills

/**
 * The picture an image or sequence clip is tiled with, at the size a row
 * `width` wide draws it, or null until it has decoded (the decode is started
 * here). Re-decoded when the row changes to a different tile size, which is
 * one of three (see `../render/thumbnails`), so a drag of the row height
 * costs at most two decodes.
 */
export function resolveStill(asset: Asset, width: number): Still | null {
	const hash = `${width}@${window.devicePixelRatio}`;
	const existing = stills.get(asset.id);
	if (existing) existing.lastUsed = touchMedia();
	if (existing?.hash === hash) return existing;

	if (!stillsFailed.has(asset.id) && !stillsDecoding.has(asset.id)) void decodeStill(asset, width, hash);

	// Whatever is there at the wrong size still beats nothing at all: it is
	// the same picture, and it is replaced the moment the right one lands.
	return existing ?? null;
}

/**
 * What a still is decoded from: the file itself, or for a mask — a file of
 * logits, not a picture — its matte rendered as one.
 */
async function stillSource(asset: Asset, width: number): Promise<Blob> {
	const file = await getAssetFile(asset);
	if (asset.type !== 'MASK') return file;

	const thumbnail = await deriveThumbnail(file, asset.mimeType, Math.ceil(width * window.devicePixelRatio));
	if (!thumbnail) throw new Error('Could not render the mask');
	return thumbnail;
}

async function decodeStill(asset: Asset, width: number, hash: string): Promise<void> {
	if (stillsDecoding.has(asset.id)) return;
	const generation = mediaGeneration;
	stillsDecoding.set(asset.id, generation);

	try {
		const bitmap = await createImageBitmap(await stillSource(asset, width));

		try {
			if (!isCurrent(generation)) return;
			// Big enough for the widest tile and the tallest row it could be
			// drawn in, and never larger than the picture itself.
			const dpr = window.devicePixelRatio;
			const scale = Math.min(1, Math.max((width * dpr) / bitmap.width, (MAX_CLIP_HEIGHT * dpr) / bitmap.height));
			const canvasWidth = Math.max(1, Math.round(bitmap.width * scale));
			const canvasHeight = Math.max(1, Math.round(bitmap.height * scale));

			const canvas = new OffscreenCanvas(canvasWidth, canvasHeight);
			canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvasWidth, canvasHeight);

			const previous = stills.get(asset.id);
			stills.set(asset.id, {
				canvas,
				width: canvasWidth,
				height: canvasHeight,
				hash,
				lastUsed: touchMedia(),
			});
			// OffscreenCanvas backing stores are native allocations. Dropping the
			// map reference alone leaves a resized timeline image resident until a
			// renderer GC happens, which can lag far behind repeated row resizes.
			if (previous) releaseCanvases([previous.canvas]);
			evictTimelineMedia();
		} finally {
			bitmap.close();
		}
	} catch (error) {
		if (isCurrent(generation)) {
			console.error('[timeline] could not decode still', error);
			stillsFailed.add(asset.id);
		}
	} finally {
		if (stillsDecoding.get(asset.id) === generation) stillsDecoding.delete(asset.id);
	}
}

// ---------------------------------------------------------------------------
// Video frames

/**
 * Asks for the tiles a video clip needs. Decodes the file's fallback spread
 * the first time it is asked about, and re-decodes the clip's own tiles
 * whenever the stretch on screen or the size of a tile has changed.
 */
export function requestFrames(request: FrameRequest): void {
	const record = assetFrames.get(request.asset.id);
	if (record) record.lastUsed = touchMedia();

	if (!record || (!record.decoding && !record.decoded)) {
		void decodeSpread(request);
	}

	if (record && record.frames.length > 0) {
		void updateClip(request);
	}
}

/**
 * The picture to draw for `timestamp` (source frames): the clip's own tile
 * where its strip reaches that far, else the nearest of the file's fallback
 * spread. Null while neither has decoded anything yet.
 */
export function pickFrame(clip: number, assetId: string, timestamp: number, interval: number): Frame | null {
	const cached = clipFrames.get(clip);
	if (cached) cached.lastUsed = touchMedia();
	const assetCached = assetFrames.get(assetId);
	if (assetCached) assetCached.lastUsed = touchMedia();
	const covered = cached !== undefined
		&& cached.assetId === assetId
		&& timestamp >= cached.start - interval
		&& timestamp <= cached.end + interval;

	const frames = (covered ? cached.frames : assetFrames.get(assetId)?.frames) ?? [];
	const index = closestFrame(frames, timestamp);

	return index < 0 ? null : frames[index]!;
}

/**
 * Gives a clip's strip to the half that was cut off it, so the copy is drawn
 * from the frames the original had rather than decoding them again. The
 * canvases are shared; only the records saying what is on screen are copied.
 */
export function cloneFramesForSplit(clip: number, copy: number): void {
	const source = clipFrames.get(clip);
	if (!source) return;

	clipFrames.set(copy, {
		...source,
		frames: source.frames.map((frame) => ({ ...frame })),
		pending: null,
		decoding: false,
		lastUsed: touchMedia(),
	});
	evictTimelineMedia();
}

/** Forgets one clip's strip, or every clip's. */
export function clearClipFrames(clip?: number): void {
	// Invalidate an in-flight CanvasSink request before dropping its record. A
	// request can otherwise finish after the clip entity is gone and reinsert
	// the old canvases into the cache.
	if (clip !== undefined && !clipFrames.has(clip)) return;
	mediaGeneration++;
	if (clip === undefined) {
		const canvases = [...clipFrames.values()].flatMap((record) => record.frames.map((frame) => frame.canvas));
		clipFrames.clear();
		releaseCanvases(canvases);
	} else {
		const record = clipFrames.get(clip)!;
		const canvases = record.frames.map((frame) => frame.canvas);
		clipFrames.delete(clip);
		releaseCanvases(canvases);
	}
}

/** Forgets everything: the clips' strips, the spreads and the stills. */
export function clearMedia(): void {
	mediaGeneration++;
	const canvases: Frame['canvas'][] = [...stills.values()].map((still) => still.canvas);
	for (const record of assetFrames.values()) {
		for (const frame of record.frames) canvases.push(frame.canvas);
	}
	for (const record of clipFrames.values()) {
		for (const frame of record.frames) canvases.push(frame.canvas);
	}
	clipFrames.clear();
	assetFrames.clear();
	stills.clear();
	stillsDecoding.clear();
	stillsFailed.clear();
	releaseCanvases(canvases);
}

/**
 * Forgets one asset's pictures, for a file that is no longer the one it was.
 */
export function forgetAssetMedia(assetId: string): void {
	mediaGeneration++;
	const canvases: Frame['canvas'][] = [];
	const still = stills.get(assetId);
	if (still) canvases.push(still.canvas);
	const asset = assetFrames.get(assetId);
	if (asset) canvases.push(...asset.frames.map((frame) => frame.canvas));
	stills.delete(assetId);
	stillsFailed.delete(assetId);
	assetFrames.delete(assetId);
	for (const [clip, frames] of clipFrames) {
		if (frames.assetId === assetId) {
			canvases.push(...frames.frames.map((frame) => frame.canvas));
			clipFrames.delete(clip);
		}
	}
	releaseCanvases(canvases);
}

/**
 * A handful of frames from across the whole file. Coarse — they are a tenth
 * of a long video apart — but they are what a clip shows the moment it lands
 * on the timeline, and what it keeps showing wherever its own strip has not
 * reached.
 */
async function decodeSpread(request: FrameRequest): Promise<void> {
	const { asset } = request;
	const generation = mediaGeneration;

	const record = assetFrames.get(asset.id) ?? { frames: [], decoding: false, decoded: false, lastUsed: touchMedia() };
	assetFrames.set(asset.id, record);
	if (record.decoding) return;

	record.decoding = true;

	try {
		const track = await getVideoTrack(asset);
		if (!track) return;

		const first = await track.getFirstTimestamp();
		const last = await track.computeDuration();
		const count = asset.duration < LONG_DURATION ? SPREAD_COUNT : LONG_SPREAD_COUNT;
		const sink = createSink(track, request);

		for (let i = 0; i < count; i++) {
			if (!isCurrent(generation) || assetFrames.get(asset.id) !== record) return;
			try {
				const wrapped = await sink.getCanvas(first + (i * (last - first)) / count);
				if (!wrapped) continue;
				if (!isCurrent(generation) || assetFrames.get(asset.id) !== record) {
					releaseCanvas(wrapped.canvas);
					return;
				}

				record.frames.push({
					timestamp: secondsToFrames(wrapped.timestamp, request.fps),
					canvas: wrapped.canvas,
				});
			} catch {
				// One frame that will not decode is not the file's whole spread.
			}
		}
	} catch (error) {
		console.error('[timeline] could not decode thumbnails', error);
	} finally {
		if (assetFrames.get(asset.id) === record) {
			record.decoding = false;
			if (isCurrent(generation)) {
				record.decoded = true;
				record.lastUsed = touchMedia();
			}
			evictTimelineMedia();
		}
	}
}

/**
 * Decodes the tiles the clip is showing. Only what is missing: scrolling into
 * new footage extends the strip at the end it moved towards, while a change
 * of zoom or tile size invalidates it and decodes the visible stretch afresh.
 *
 * One decode runs at a time per clip, and a request that arrives while one is
 * running replaces whatever was queued behind it — the work that finally runs
 * is for where the timeline ended up, not everywhere it passed through.
 */
async function updateClip(request: FrameRequest): Promise<void> {
	const generation = mediaGeneration;
	const cached = clipFrames.get(request.clip) ?? {
		assetId: request.asset.id,
		frames: [],
		start: -1,
		end: -1,
		request: null,
		pending: null,
		decoding: false,
		lastUsed: touchMedia(),
	};
	clipFrames.set(request.clip, cached);

	if (cached.decoding) {
		cached.pending = request;
		return;
	}

	try {
		cached.decoding = true;
		cached.lastUsed = touchMedia();
		if (cached.assetId !== request.asset.id) {
			// A clip can be rebound while its previous asset is still decoding.
			// Drop those canvases before any draw pass can show the wrong source.
			cached.assetId = request.asset.id;
			const previousFrames = cached.frames;
			cached.frames = [];
			releaseCanvases(previousFrames.map((frame) => frame.canvas));
			cached.start = -1;
			cached.end = -1;
			cached.request = null;
		}

		if (!isCurrent(generation) || clipFrames.get(request.clip) !== cached) return;
		if (rangeHash(cached.request) === rangeHash(request)) return;

		const wanted = tileRange(request);
		const resized = sizeHash(cached.request) !== sizeHash(request);
		const rescaled = cached.request?.interval !== request.interval;
		const overlaps = wanted.start < cached.end && cached.start < wanted.end;

		let from = 0;
		let to = 0;

		if (rescaled || resized || !overlaps) {
			// Nothing on screen is worth keeping: every tile is the wrong size
			// or covers the wrong stretch, so the whole range is decoded again.
			from = wanted.firstIndex;
			to = wanted.lastIndex;
			for (const frame of cached.frames) frame.stale = true;
		} else if (wanted.start < cached.start) {
			from = wanted.firstIndex;
			to = Math.floor(cached.start / request.interval);
		} else if (wanted.end > cached.end) {
			from = Math.floor(cached.end / request.interval);
			to = wanted.lastIndex;
		}

		for (const frame of cached.frames) {
			if (frame.timestamp > wanted.end || frame.timestamp < wanted.start) frame.stale = true;
		}

		const count = to - from;

		// The strip already reaches across everything on screen.
		if (count <= 0) {
			const previousFrames = cached.frames;
			cached.frames = keep(previousFrames);
			releaseCanvases(previousFrames.filter((frame) => !cached.frames.includes(frame)).map((frame) => frame.canvas));
			cached.start = wanted.start;
			cached.end = wanted.end;
			cached.request = request;
			return;
		}

		const track = await getVideoTrack(request.asset);
		if (!track || cached.assetId !== request.asset.id) return;

		const sink = createSink(track, request);

		for (let i = 0; i < count; i++) {
			if (!isCurrent(generation) || clipFrames.get(request.clip) !== cached || cached.assetId !== request.asset.id) return;
			try {
				const wrapped = await sink.getCanvas(((from + i) * request.interval) / request.fps);
				if (!wrapped) continue;
				if (!isCurrent(generation) || clipFrames.get(request.clip) !== cached) {
					releaseCanvas(wrapped.canvas);
					return;
				}

				// The decoder may snap to the nearest keyframe, so the frame is
				// filed under the timestamp it actually came back with.
				const timestamp = secondsToFrames(wrapped.timestamp, request.fps);

				// The frames it replaces are dropped only now, so the strip is
				// never blank while the new ones are on their way.
				const previousFrames = cached.frames;
				cached.frames = keep(previousFrames, timestamp);
				releaseCanvases(previousFrames.filter((frame) => !cached.frames.includes(frame)).map((frame) => frame.canvas));
				cached.frames.push({ timestamp, canvas: wrapped.canvas, stale: false });
			} catch {
				// One tile that will not decode is not the whole strip.
			}
		}

		if (!isCurrent(generation) || clipFrames.get(request.clip) !== cached || cached.assetId !== request.asset.id) return;
		const previousFrames = cached.frames;
		cached.frames = keep(previousFrames);
		releaseCanvases(previousFrames.filter((frame) => !cached.frames.includes(frame)).map((frame) => frame.canvas));
		cached.start = wanted.start;
		cached.end = wanted.end;
		cached.request = request;
		cached.lastUsed = touchMedia();
		evictTimelineMedia();
	} catch (error) {
		console.error('[timeline] could not update thumbnails', error);
	} finally {
		if (clipFrames.get(request.clip) === cached) cached.decoding = false;
	}

	if (!isCurrent(generation) || clipFrames.get(request.clip) !== cached) return;
	const pending = cached.pending;
	if (pending) {
		cached.pending = null;
		void updateClip(pending);
	}
}

/**
 * The tiles to have decoded: the ones the visible stretch falls on, one
 * either side, and never past the ends of the file.
 */
function tileRange(request: FrameRequest) {
	const { firstFrame, lastFrame, interval, asset } = request;

	const lastTile = Math.floor(secondsToFrames(asset.duration, request.fps) / interval);
	const firstIndex = Math.max(Math.floor(firstFrame / interval) - TILE_MARGIN, 0);
	const lastIndex = Math.min(Math.floor(lastFrame / interval) + TILE_MARGIN, lastTile);

	return { firstIndex, lastIndex, start: firstIndex * interval, end: lastIndex * interval };
}

function createSink(track: InputVideoTrack, request: FrameRequest): CanvasSink {
	const dpr = window.devicePixelRatio;
	return new CanvasSink(track, { width: request.width * dpr, height: request.height * dpr, fit: 'cover' });
}

/** The strip without what has been superseded, in the order it is drawn. */
function keep(frames: Frame[], upTo?: number): Frame[] {
	return frames
		.filter((frame) => !frame.stale || (upTo !== undefined && frame.timestamp > upTo))
		.sort((a, b) => a.timestamp - b.timestamp);
}

function rangeHash(request: FrameRequest | null): string {
	if (!request) return '';
	return `${sizeHash(request)}-${request.interval}-${request.firstFrame}-${request.lastFrame}`;
}

function sizeHash(request: FrameRequest | null): string {
	if (!request) return '';
	return `${request.width}x${request.height}@${window.devicePixelRatio}`;
}

/** The frame nearest `timestamp`, or -1 when there are none. */
function closestFrame(frames: Frame[], timestamp: number): number {
	if (frames.length === 0) return -1;

	let low = 0;
	let high = frames.length - 1;
	let closest = -1;
	let distance = Infinity;

	while (low <= high) {
		const mid = (low + (high - low + 1) / 2) | 0;
		const value = frames[mid]!.timestamp;
		const delta = Math.abs(value - timestamp);

		if (delta < distance) {
			distance = delta;
			closest = mid;
		}

		if (value < timestamp) low = mid + 1;
		else if (value > timestamp) high = mid - 1;
		else return mid;
	}

	return closest;
}
