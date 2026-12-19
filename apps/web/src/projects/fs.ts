/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MAIN_CHANNELS } from '@desktop-host/main-channels';
import { mainBridge } from '@/lib/ipc';
import { ElectronFileHandle } from '@/lib/electron-file-handle';
import { ElectronWritableFileHandle } from '@/lib/electron-file-writable';
import { isAbsoluteSource } from '@orbital/assets';

import type { ProjectFS } from '@orbital/assets';

type ImportFile = <T>(file: File, register: (source: string, beforeRegister?: () => void) => Promise<T>, paid?: unknown) => Promise<T>;
export const legacyImportFor = (_fs: ProjectFS): ImportFile | undefined => undefined;

export function projectMediaSource(_dir: string, source: string): string {
  return source;
}

async function writeBlob(path: string, blob: Blob): Promise<void> {
  const writable = await (await new ElectronWritableFileHandle(path).createWritable()).getWriter();
  try {
    let position = 0;
    const reader = blob.stream().getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write({ type: 'write', data: value, position });
      position += value.byteLength;
    }
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
}

export function createProjectFS(dir: string): ProjectFS {
  const separator = dir.includes('\\') ? '\\' : '/';
  const root = dir.endsWith(separator) ? dir.slice(0, -1) : dir;
  const absolute = (source: string) => isAbsoluteSource(source) ? source : `${root}${separator}${source.split('/').join(separator)}`;
  return {
    absolute,
    readManifest: () => mainBridge.call(MAIN_CHANNELS.PROJECTS_MANIFEST_READ, { dir }),
    writeManifest: (manifest) => mainBridge.call(MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE, { dir, manifest }),
    list: (source) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_LIST, { dir, source }),
    stat: (source) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_STAT, { dir, source }),
    file: (source) => new ElectronFileHandle(absolute(source)).getFile(),
    write: (path, blob) => writeBlob(absolute(path), blob),
    remove: (path) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_REMOVE, { dir, path }),
    requireRemoveSuccess: false,
    realPath: (source) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_REAL_PATH, { dir, source }),
    pathOf: (file) => window.desktop?.getPathForFile(file) || null,
  };
}
