/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';

import { VectorPath, VideoDecoderHandle } from '../traits';
import { parsePath } from '../math/path';
import { createRuntimeWorld } from './create-world';
import { store } from './store';

import type { VideoDecoderInstance } from '../media/video';

// Guards our koota patch: upstream leaves a removed trait's value in its slot.
it('lets go of what a destroyed entity held, after its onRemove hooks read it', () => {
	const world = createRuntimeWorld('release');
	try {
		const entity = world.spawn(VectorPath({ geometry: parsePath('M0 0L10 10').geometry }), VideoDecoderHandle);
		const id = entity.id();
		const dispose = vi.fn();
		entity.set(VideoDecoderHandle, { dispose } as unknown as VideoDecoderInstance);

		entity.destroy();

		expect(dispose).toHaveBeenCalledOnce();
		expect(store(world, VectorPath).geometry[id]).toBeUndefined();
		expect(store(world, VideoDecoderHandle)[id]).toBeUndefined();
	} finally {
		world.destroy();
	}
});
