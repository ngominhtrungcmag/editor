/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The asset library's view of a project folder on desktop: the main process
// reads and writes the manifest (as YAML) and lists and stats files; bytes
// come in as real Files (see ElectronFileHandle) and go out through the
// streaming FILE_WRITE_* channels.

import { MAIN_CHANNELS } from '@desktop-host/main-channels';
import { mainBridge } from '@/lib/ipc';
import { finderProjectFile } from '@/lib/tauri-desktop';
import { ElectronFileHandle } from '@/lib/electron-file-handle';
import { ElectronWritableFileHandle } from '@/lib/electron-file-writable';
import { isAbsoluteSource, isUrlSource, normalizeManifest } from '@orbital/assets';
import { isTauriDesktop } from './host';
import { importTauriMedia, writeTauriAsset } from './tauri-media-import';

import type { Manifest, ProjectFS } from '@orbital/assets';
import type { PaidMediaImport } from './tauri-media-import';

/** Streams `blob` to an absolute path in chunks. */
async function writeBlob(path: string, blob: Blob): Promise<void> {
	const target = new ElectronWritableFileHandle(path);
	const writable = await target.createWritable();
	const writer = writable.getWriter();
	try {
		let position = 0;
		const reader = blob.stream().getReader();
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			await writer.write({ type: 'write', data: value, position });
			position += value.byteLength;
		}
		await writer.close();
	} catch (error) {
		await writer.abort().catch(() => {});
		throw error;
	}
}

/** Converts a granted local path to its portable manifest spelling. */
export function projectMediaSource(dir: string, source: string): string {
	const windows = /^[a-z]:[\\/]|^\\\\/i.test(dir);
	const root = (windows ? dir.replace(/\\/g, '/') : dir).replace(/\/+$/, '');
	const path = windows ? source.replace(/\\/g, '/') : source;
	const absolute = isAbsoluteSource(source) || path.startsWith('/');
	const suffix = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
	const inside = absolute && !suffix.split('/').some((part) => part === '.' || part === '..');
	const relative = inside ? suffix : path;

	if (!absolute && relative.split('/').some(
		// eslint-disable-next-line no-control-regex -- Control characters are invalid in media paths.
		(part) => !part || part === '.' || part === '..' || /[\\:\x00-\x1f\x7f]/.test(part),
	)) throw new Error('Media path is outside the active project.');
	return inside ? relative : path;
}

function portableManifest(dir: string, value: unknown): Manifest {
	const manifest = normalizeManifest(value);
	for (const asset of manifest.assets) {
		if (isUrlSource(asset.source)) continue;
		try {
			asset.source = projectMediaSource(dir, asset.source);
		} catch {
			// Keep legacy links visible. Scoped filesystem methods refuse access.
		}
	}
	return manifest;
}

type ImportFile = <T>(file: File, register: (source: string, beforeRegister?: () => void) => Promise<T>, paid?: PaidMediaImport) => Promise<T>;
const tauriImports = new WeakMap<ProjectFS, ImportFile>();
export const tauriImportFor = (fs: ProjectFS): ImportFile | undefined => tauriImports.get(fs);

/** The `ProjectFS` of the project folder at `dir`. */
export function createProjectFS(dir: string): ProjectFS {
	const tauri = isTauriDesktop();
	const separator = (tauri ? /^[a-z]:\\|^\\\\/i.test(dir) : dir.includes('\\')) ? '\\' : '/';
	const scoped = (source: string) => tauri ? projectMediaSource(dir, source) : source;
	const root = tauri && dir.endsWith(separator) ? dir.slice(0, -1) : dir;
	const absolute = (source: string): string =>
		isAbsoluteSource(source) ? source : `${root}${separator}${scoped(source).split('/').join(separator)}`;
	const importedFiles = new Map<string, File>();

	const fs: ProjectFS = {
		absolute,
		readManifest: async () => {
			const manifest = await mainBridge.call(MAIN_CHANNELS.PROJECTS_MANIFEST_READ, { dir });
			return tauri ? portableManifest(dir, manifest) : manifest;
		},
		writeManifest: (manifest: Manifest) => mainBridge.call(MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE, { dir, manifest: tauri ? portableManifest(dir, manifest) : manifest }),
		list: async (source) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_LIST, { dir, source: scoped(source) }),
		stat: async (source) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_STAT, { dir, source: scoped(source) }),
		file: async (source) => importedFiles.get(scoped(source)) ?? new ElectronFileHandle(absolute(source)).getFile(),
		write: (path, blob) => tauri ? writeTauriAsset(dir, scoped(path), blob) : writeBlob(absolute(path), blob),
		remove: async (path) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_REMOVE, { dir, path: scoped(path) }),
		requireRemoveSuccess: tauri,
		realPath: async (source) => mainBridge.call(MAIN_CHANNELS.PROJECTS_FS_REAL_PATH, { dir, source: scoped(source) }),
		pathOf: (file) => window.desktop?.getPathForFile(file) || null,
	};

	if (tauri) tauriImports.set(fs, async (file, register, paid) => {
		const finder = finderProjectFile(file);
		if (finder) {
			const { path } = await finder.file;
			const source = projectMediaSource(dir, path);
			if (!await fs.stat(source)) throw new Error('The imported media file is unavailable.');
			finder.beginRegistration();
			return register(source, finder.verify);
		}
		const path = await importTauriMedia(file, paid);
		if (!isAbsoluteSource(path)) throw new Error('Invalid Tauri media import path.');
		const source = projectMediaSource(dir, path);
		const stat = await fs.stat(source);
		if (!stat || stat.size !== file.size) throw new Error('The imported media file changed before registration.');
		const imported = new File([file], file.name, { type: file.type, lastModified: Math.floor(stat.mtime) });
		importedFiles.set(source, imported);
		try {
			return await register(source);
		} finally {
			if (importedFiles.get(source) === imported) importedFiles.delete(source);
		}
	});
	return fs;
}
