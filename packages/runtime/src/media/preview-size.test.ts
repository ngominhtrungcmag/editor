/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
	PREVIEW_MAX_HEIGHT,
	PREVIEW_MAX_WIDTH,
	constrainPreviewSize,
} from './preview-size';

describe('preview decode size', () => {
	it('leaves a small landscape box unchanged', () => {
		expect(constrainPreviewSize(640, 360)).toEqual({ width: 640, height: 360 });
	});

	it('caps a large landscape box at the preview budget', () => {
		expect(constrainPreviewSize(3840, 2160)).toEqual({
		width: PREVIEW_MAX_WIDTH,
		height: PREVIEW_MAX_HEIGHT,
		});
	});

	it('preserves portrait aspect ratio while fitting both edges', () => {
		expect(constrainPreviewSize(2160, 3840)).toEqual({ width: 405, height: 720 });
	});

	it('handles invalid dimensions without producing zero-sized decode targets', () => {
		expect(constrainPreviewSize(0, -10)).toEqual({ width: 1, height: 1 });
		expect(constrainPreviewSize(Number.NaN, 100)).toEqual({ width: 1, height: 1 });
	});

	it('does not upscale a low-resolution source', () => {
		expect(constrainPreviewSize(320, 180)).toEqual({ width: 320, height: 180 });
	});
});
