/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Motion blur by subframes: several instants inside each frame's shutter are
 * drawn and averaged. The approach (subframes spread over a half-open shutter,
 * summed in RGB before encoding) is credited to seek2mp4 by Tong Duc Thanh Nam,
 * https://github.com/TongDucThanhNam/seek2mp4 (Apache-2.0). The code is our own.
 */

/** The most subframes one output frame may average. */
export const MAX_SUBFRAMES = 16;

/** How much of a frame the shutter is open for: 0.5 is a 180° shutter. */
const SHUTTER = 0.5;

/** The capture-world layout `subframes` asks for, or null for no blur. */
export function motionBlurOf(subframes: number | undefined): { samples: number; stride: number } | null {
	if (subframes === undefined || subframes === 1) return null;
	if (!Number.isInteger(subframes) || subframes < 1 || subframes > MAX_SUBFRAMES) {
		throw new RangeError(`video.subframes must be a whole number from 1 to ${MAX_SUBFRAMES}, got ${subframes}`);
	}
	return { samples: subframes, stride: subframes / SHUTTER };
}

/** Averages `samples` drawings of `canvas`, then puts the result back on it. */
export function createFrameAccumulator(canvas: HTMLCanvasElement, samples: number) {
	const sum = document.createElement('canvas');
	sum.width = canvas.width;
	sum.height = canvas.height;
	// shortcut: a host without float16 canvases sums in 8 bits and may band slightly, revisit if one is supported.
	const sumCtx = sum.getContext('2d', { colorType: 'float16' } as CanvasRenderingContext2DSettings)!;
	const ctx = canvas.getContext('2d')!;
	sumCtx.globalCompositeOperation = 'lighter';
	sumCtx.globalAlpha = 1 / samples;

	return {
		add(): void {
			sumCtx.drawImage(canvas, 0, 0);
		},
		flush(): void {
			ctx.save();
			ctx.resetTransform();
			ctx.globalAlpha = 1;
			ctx.globalCompositeOperation = 'copy';
			ctx.drawImage(sum, 0, 0);
			ctx.restore();
			sumCtx.clearRect(0, 0, sum.width, sum.height);
		},
	};
}
