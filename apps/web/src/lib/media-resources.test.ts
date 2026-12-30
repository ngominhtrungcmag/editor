/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from 'vitest';
import { setMediaJobPressure } from '@orbital/assets';
import { setPreviewCacheResources } from '@orbital/runtime/media';
import { MAIN_CHANNELS, type MediaResources } from '@desktop-host/main-channels';
import { mainBridge } from './ipc';
import { connectMediaResources } from './media-resources';

vi.mock('@orbital/assets', () => ({ setMediaJobPressure: vi.fn() }));
vi.mock('@orbital/runtime/media', () => ({ setPreviewCacheResources: vi.fn() }));
vi.mock('./ipc', () => ({ mainBridge: { call: vi.fn(), handle: vi.fn() } }));

beforeEach(() => vi.clearAllMocks());

it('applies pressure and window count already set when the renderer subscribes', async () => {
  vi.mocked(mainBridge.call).mockResolvedValue({
    totalMemory: 24 * 1024 ** 3, memoryPressure: true, thermalPressure: false, windowCount: 2,
  });

  connectMediaResources();
  await Promise.resolve();

  expect(setPreviewCacheResources).toHaveBeenCalledExactlyOnceWith(24 * 1024 ** 3, true, 2);
  expect(setMediaJobPressure).toHaveBeenCalledExactlyOnceWith(true);
});

it('uses a live resource update in preference to a late startup reply', async () => {
  const initial = Promise.withResolvers<MediaResources>();
  vi.mocked(mainBridge.call).mockReturnValue(initial.promise);
  connectMediaResources();
  const [[channel, update]] = vi.mocked(mainBridge.handle).mock.calls;
  expect(channel).toBe(MAIN_CHANNELS.MEDIA_RESOURCES_CHANGED);
  update({ totalMemory: 24 * 1024 ** 3, memoryPressure: false, thermalPressure: true, windowCount: 3 });
  initial.resolve({ totalMemory: 24 * 1024 ** 3, memoryPressure: false, thermalPressure: false, windowCount: 1 });
  await initial.promise;

  expect(setPreviewCacheResources).toHaveBeenCalledExactlyOnceWith(24 * 1024 ** 3, false, 3);
  expect(setMediaJobPressure).toHaveBeenCalledExactlyOnceWith(true);
});
