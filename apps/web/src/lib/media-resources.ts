/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { setMediaJobPressure } from '@orbital/assets';
import { setPreviewCacheResources } from '@orbital/runtime/media';
import { MAIN_CHANNELS, type MediaResources } from '@desktop-host/main-channels';
import { isLegacyDesktop } from './desktop';
import { mainBridge } from './ipc';

/** Apply host signals independently of the user-facing memory warning. */
export function connectMediaResources(): void {
  if (isLegacyDesktop()) return;
  const apply = ({ totalMemory, memoryPressure, thermalPressure, windowCount }: MediaResources) => {
    setPreviewCacheResources(totalMemory, memoryPressure, windowCount);
    setMediaJobPressure(memoryPressure || thermalPressure);
  };
  let receivedUpdate = false;
  mainBridge.handle(MAIN_CHANNELS.MEDIA_RESOURCES_CHANGED, (resources) => {
    receivedUpdate = true;
    apply(resources);
  });
  void mainBridge.call(MAIN_CHANNELS.MEDIA_RESOURCES, undefined).then((resources) => {
    if (!receivedUpdate) apply(resources);
  }).catch(() => { /* Older desktop hosts keep the renderer defaults. */ });
}
