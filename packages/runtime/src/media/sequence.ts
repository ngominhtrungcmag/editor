/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { assert } from '../utils/assert';
import { FrameCache } from './frame-cache';
import { registerMediaCache, type MediaCacheLease } from './cache-budget';
import { constrainPreviewSize } from './preview-size';

import type { SequenceAsset } from '@orbital/assets';

const FRAME_EXTENSIONS = /\.(png|jpe?g|webp|avif|bmp|gif)$/i;

export type SequenceBufferMode = 'discarded' | 'idle' | 'alive';
const IDLE_TIMEOUT_MS = 10_000;

type SequenceFrame = { getFile: () => Promise<File> };

export class SequenceDecoder {
	public currentFrame: number = 0;
	public errored = false;
	public disposed = false;
	public hasCache = true;
	public asset: SequenceAsset;
	public mode: SequenceBufferMode = 'alive';
	public initialized: Promise<void>;

	/**
	 * Frames per second the folder is played at (see the SourceFrameRate
	 * trait). Read on every seek rather than baked in, so an element retiming
	 * its sequence does not cost a rebuild — and the frames the decoder holds
	 * are the right ones either way.
	 */
	public frameRate: number;

	private frames: SequenceFrame[] = [];
	private lastRenderedFrame: number = -1;
	private seekGeneration = 0;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private seekLock: Promise<void> = Promise.resolve();
	private pendingBitmap: { frame: number; generation: number } | null = null;
	private bitmapDrain: Promise<void> | null = null;
	private readonly cacheLease: MediaCacheLease;

	public readonly cache = new FrameCache({ pixels: 720 * 720, count: 49 });
	public readonly canvas = new OffscreenCanvas(0, 0);
	public readonly ctx = this.canvas.getContext('2d')!;

	public constructor(asset: SequenceAsset, hasCache: boolean) {
		this.hasCache = hasCache;
		this.asset = asset;
		this.frameRate = asset.frameRate;
		this.cacheLease = registerMediaCache(this.cache, (refill) => {
			this.dropCache();
			if (refill) queueMicrotask(() => {
				if (this.hasCache && !this.disposed && this.mode === 'alive' && this.currentFrame >= 0) {
					void this.seekTo(this.currentFrame, this.frameRate);
				}
			});
		});
		this.initialized = this.initialize();
	}

	private async initialize() {
		try {
			const entries: { name: string; getFile: () => Promise<File> }[] = [];

			for await (const [name, entry] of this.asset.directoryHandle.entries()) {
				if (entry.kind !== 'file' || typeof entry.getFile !== 'function') continue;
				if (!FRAME_EXTENSIONS.test(name)) continue;
				entries.push({ name, getFile: entry.getFile.bind(entry) });
			}

			// Natural-order sort so frame_2 comes before frame_10.
			entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
			// Probe one frame so permission or directory errors still surface during
			// initialization, while the remaining files stay lazy.
			await entries[0]?.getFile();
			// Keep handles, rather than materialising every file in the directory.
			// A sequence can contain thousands of frames and only the current cache
			// window should occupy decoded or file-backed memory.
			this.frames = entries;
			assert(this.frames.length > 0, 'No frames found');
		} catch {
			this.errored = true;
		}
	}

	private updateBitmap(frameIndex: number) {
		if (frameIndex === this.lastRenderedFrame) return;
		const tile = this.cache.findTile(frameIndex);
		if (!tile) return;
		const ctx = this.ctx;

		if (this.canvas.width !== tile.width || this.canvas.height !== tile.height) {
			this.canvas.width = tile.width;
			this.canvas.height = tile.height;
			ctx.imageSmoothingEnabled = false;
		}

		ctx.clearRect(0, 0, tile.width, tile.height);
		ctx.drawImage(
			this.cache.atlas,
			tile.x,
			tile.y,
			tile.width,
			tile.height,
			0,
			0,
			tile.width,
			tile.height,
		);

		this.lastRenderedFrame = frameIndex;
	}

	public toBitmap() {
		if (this.hasCache) this.cacheLease.present();
		if (this.canvas.width === 0 || this.canvas.height === 0) {
			return null;
		}

		return this.canvas;
	}

	private computeWindow(targetFrame: number, forward: boolean): [number, number] {
		const span = this.cache.config.count - 2;
		const lastFrameIndex = this.frames.length - 1;

		// Whole video fits in the cache — keep all of it.
		if (lastFrameIndex <= span) {
			return [0, lastFrameIndex];
		}

		const ahead = Math.round((span * 2) / 3);
		const behind = span - ahead;

		let left = targetFrame - (forward ? behind : ahead);
		let right = targetFrame + (forward ? ahead : behind);

		// Push budget that falls outside the boundaries onto the other side.
		if (left < 0) {
			right -= left;
			left = 0;
		}
		if (right > lastFrameIndex) {
			left -= right - lastFrameIndex;
			right = lastFrameIndex;
		}

		return [Math.max(0, left), Math.min(lastFrameIndex, right)];
	}

	private decodeSize(width: number, height: number): { width: number; height: number } | undefined {
		if (!this.hasCache) return undefined;
		return constrainPreviewSize(width, height);
	}

	private async updateBitmapAsync(frame: number, generation: number) {
		try {
			await this.initialized;
			const entry = this.frames[frame];
			if (entry === undefined || this.disposed || generation !== this.seekGeneration) return;
			const file = await entry.getFile();
			if (this.disposed || generation !== this.seekGeneration) return;
			const size = this.decodeSize(this.asset.width, this.asset.height);
			const bitmap = size
				? await createImageBitmap(file, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' })
				: await createImageBitmap(file);
			try {
				if (this.disposed || generation !== this.seekGeneration) return;

				if (this.canvas.width !== bitmap.width || this.canvas.height !== bitmap.height) {
					this.canvas.width = bitmap.width;
					this.canvas.height = bitmap.height;
					this.ctx.imageSmoothingEnabled = false;
				}

				this.ctx.clearRect(0, 0, bitmap.width, bitmap.height);
				this.ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height);
			} finally {
				bitmap.close();
			}
		} catch { /** ignore */ }
	}

	/** Runs at most one uncached decode and keeps only the newest pending seek. */
	private drainBitmapQueue(): Promise<void> {
		if (this.bitmapDrain) return this.bitmapDrain;
		this.bitmapDrain = (async () => {
			while (this.pendingBitmap) {
				const request = this.pendingBitmap;
				this.pendingBitmap = null;
				await this.updateBitmapAsync(request.frame, request.generation);
			}
		})().finally(() => {
			this.bitmapDrain = null;
			if (this.pendingBitmap && !this.disposed) void this.drainBitmapQueue();
		});
		return this.bitmapDrain;
	}

	public async seekTo(frame: number, frameRate: number) {
		const targetFrame = Math.round((frame / frameRate) * this.frameRate);

		// Path without cache
		if (!this.hasCache) {
			const generation = ++this.seekGeneration;
			this.currentFrame = targetFrame;
			// Keep one file read/decode in flight while scrubbing. Generation checks
			// discard stale results, while this latest-only queue prevents a fast drag
			// from accumulating one promise and file read for every pointer event.
			this.pendingBitmap = { frame: targetFrame, generation };
			return this.drainBitmapQueue();
		}

		this.pendingBitmap = null;
		this.seekGeneration++;
		this.updateBitmap(targetFrame);

		const isCurrentFrame = targetFrame === this.currentFrame;
		const isEmpty = this.frames.length === 0;
		const isIdle = this.mode === 'idle' && isCurrentFrame;
		const isCached = this.cache.has(targetFrame) && isCurrentFrame;
		const errored = this.errored;

		if (isEmpty || isCached || isIdle || errored) {
			return;
		}

		this.touch();

		const generation = ++this.seekGeneration;

		// When the cache does not have the target frame, forward must be true (latency optimization)
		const forward = this.cache.has(targetFrame) ? targetFrame >= this.currentFrame : true;
		this.currentFrame = targetFrame;

		const [left, right] = this.computeWindow(targetFrame, forward);
		this.cache.leftFrameIndex = left;
		this.cache.rightFrameIndex = right;

		let run: Promise<void>
		if (forward) {
			run = this.seekLock.then(() => this.fillCache([targetFrame, this.cache.rightFrameIndex], generation));
		} else {
			// +1 to include the target frame
			run = this.seekLock.then(() => this.fillCache([this.cache.leftFrameIndex, targetFrame], generation));
		}

		// Run after the previous seek finishes — never concurrently.
		this.seekLock = run.catch(() => { });
	}

	private async fillCache(range: [number, number], generation: number): Promise<void> {
		if (this.disposed || generation !== this.seekGeneration || range[0] > range[1]) return;

		for (let index = range[0]; index <= range[1]; index++) {
			const entry = this.frames[index];
			if (entry === undefined || this.cache.has(index)) continue;

			try {
				const file = await entry.getFile();
				if (this.disposed || generation !== this.seekGeneration) break;
				const size = this.decodeSize(this.asset.width, this.asset.height);
				const bitmap = size
					? await createImageBitmap(file, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high' })
					: await createImageBitmap(file);
				try {
					if (this.disposed || generation !== this.seekGeneration) break;
					this.cache.insert(bitmap, index);
				} finally {
					bitmap.close();
				}
				this.cacheLease.enforce();
				this.updateBitmap(this.currentFrame);
			} catch { /** ignore */ }

			if (this.disposed || generation !== this.seekGeneration) break;
		}
	}

	private touch() {
		this.mode = 'alive';
		this.cacheLease.touch();
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
		}
		this.idleTimer = setTimeout(() => this.idle(), IDLE_TIMEOUT_MS);
	}

	public idle() {
		if (this.mode !== 'alive') return;
		this.mode = 'idle';
		this.cacheLease.idle();

		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}

		this.dropCache();
	}

	private dropCache() {
		// Cancel a fill that was decoding into this cache. Without a generation
		// bump an idle or budget-evicted decoder can repopulate the atlas shortly
		// after it was cleared.
		this.seekGeneration++;
		this.pendingBitmap = null;
		this.cache.dispose();
		this.lastRenderedFrame = -1;
	}


	public dispose() {
		if (this.mode === 'discarded') return;
		this.mode = 'discarded';
		this.disposed = true;

		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}

		this.dropCache();
		this.cacheLease.release();

		// Release the display canvas backing store.
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.lastRenderedFrame = -1;
	}
}
