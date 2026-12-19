/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { AssetLibrary } from '@orbital/assets';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAIN_CHANNELS, MAIN_WIRE } from '@desktop-host/main-channels';
import { createComponent, createRoot } from 'solid-js';

import type { Manifest } from '@orbital/assets';

const mocks = vi.hoisted(() => ({
	call: vi.fn(),
	importMedia: vi.fn(),
	nativeFile: vi.fn(),
	error: vi.fn(),
}));
vi.mock('solid-js', () => vi.importActual<typeof import('solid-js')>('solid-js/dist/solid.js'));
vi.mock('@/lib/ipc', () => ({ mainBridge: { call: mocks.call } }));
vi.mock('@/lib/db', () => ({ moveProjectRecord: vi.fn(), rememberProject: vi.fn() }));
vi.mock('@/lib/electron-file-handle', () => ({
	ElectronFileHandle: class {
		constructor(private path: string) {}
		getFile() { return mocks.nativeFile(this.path); }
	},
}));
vi.mock('./tauri-media-import', () => ({ importTauriMedia: mocks.importMedia }));
vi.mock('@/context/commands', () => ({ useCommand: () => {} }));
vi.mock('@orbital/runtime', () => ({ getActiveEntity: vi.fn() }));
vi.mock('@orbital/jsx', () => ({ parseSource: vi.fn() }));
vi.mock('@orbital/koota-solid', () => ({ useTrait: vi.fn(), useWorld: vi.fn() }));
vi.mock('@/engine/insert-asset', () => ({ insertAsset: vi.fn() }));
vi.mock('@/engine/new-scene', () => ({ insertAssetsInNewScene: vi.fn() }));
vi.mock('@/engine/timeline/media', () => ({ forgetAssetMedia: vi.fn() }));
vi.mock('@/engine/timeline/peaks', () => ({ forgetAssetPeaks: vi.fn() }));
vi.mock('@/engine/traits', () => ({ ProjectConfig: {} }));
vi.mock('somoto', () => ({ toast: { error: mocks.error } }));

const dir = '/draft/project';
const copied = '/saved/copy';
const source = 'assets/generated.png';
const file = new File(['image bytes'], 'picture.png', { type: 'image/png', lastModified: 10 });

beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	vi.stubGlobal('window', Object.assign(new EventTarget(), {
		__TAURI__: {},
		location: { reload: vi.fn() },
		localStorage: { getItem: () => null, setItem: vi.fn() },
	}));
});
afterEach(() => vi.unstubAllGlobals());

it.each([true, false])('keeps rejected assets only when native removal must succeed (Tauri: %s)', async (tauri) => {
	if (!tauri) vi.stubGlobal('window', { desktop: {} });
	const { createProjectFS } = await import('./fs');
	const library = new AssetLibrary(createProjectFS(dir));
	const records = ['declined', 'failed', 'removed'].map((id) => ({
		id, source: `assets/${id}.png`, path: `Media/${id}.png`,
		type: 'IMAGE', mimeType: 'image/png', width: 1, height: 1, createdAt: '',
	}));
	const confirmation = Promise.withResolvers<void>();
	const write = vi.fn();
	mocks.call.mockImplementation(async (channel, data) => {
		switch (channel) {
			case MAIN_CHANNELS.PROJECTS_MANIFEST_READ:
				return { version: 1, folders: ['Media'], assets: records };
			case MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE:
				write(data.manifest);
				return;
			case MAIN_CHANNELS.PROJECTS_FS_LIST:
				return [];
			case MAIN_CHANNELS.PROJECTS_FS_STAT:
				return null;
			case MAIN_CHANNELS.PROJECTS_FS_REMOVE:
				if (data.path === records[0].source) return confirmation.promise;
				if (data.path === records[1].source) throw new Error('Project media changed');
				return null;
			default:
				throw new Error(`Unexpected call ${channel}`);
		}
	});
	await library.load();
	const removing = library.deleteFolder('Media');
	try {
		if (tauri) expect(library.get('declined')).toBeDefined();
	} finally {
		confirmation.reject(new Error('Moving media to trash was declined.'));
		await removing.catch(() => {});
	}
	if (tauri) {
		await expect(removing).rejects.toThrow('Moving media to trash was declined.');
		expect(library.get('declined')).toBeDefined();
		expect(library.get('failed')).toBeDefined();
	} else {
		await expect(removing).resolves.toHaveLength(3);
	}
	expect(library.get('removed')).toBeUndefined();
	await library.flush(true);
	expect(write).toHaveBeenLastCalledWith({
		version: 1, folders: tauri ? ['Media'] : [],
		assets: tauri ? records.slice(0, 2) : [],
	});
});

it('holds Save As and close through media probing and manifest persistence, then resolves the reopened copy', async () => {
	const dimensions = Promise.withResolvers<{ width: number; height: number; close(): void }>();
	const probe = vi.fn(() => dimensions.promise);
	vi.stubGlobal('createImageBitmap', probe);

	const { createProjectFS } = await import('./fs');
	const { importFiles } = await import('@/engine/asset-actions');
	const { registerTauriDrain, withTauriProjectTransition } = await import('./pending');
	const { pickSaveLocation, saveProject } = await import('./host');
	const library = new AssetLibrary(createProjectFS(dir));
	const unregister = registerTauriDrain(() => library.flush(true));
	const write = Promise.withResolvers<void>();
	const manifestWrite = vi.fn<(manifest: Manifest) => void>();
	let persisted: Manifest | undefined;
	mocks.importMedia.mockResolvedValue(`${dir}/${source}`);
	mocks.nativeFile.mockResolvedValue(file);
	mocks.call.mockImplementation((channel, data) => {
		switch (channel) {
			case MAIN_CHANNELS.PROJECTS_FS_STAT:
				return Promise.resolve({ size: file.size, mtime: 10 });
			case MAIN_CHANNELS.PROJECTS_FS_LIST:
				return Promise.resolve(data.source === 'assets'
					? [{ name: 'generated.png', kind: 'file', size: file.size, mtime: 10 }]
					: []);
			case MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE:
				persisted = data.manifest;
				manifestWrite(data.manifest);
				return write.promise;
			case MAIN_CHANNELS.PROJECTS_PICK_SAVE:
				return Promise.resolve(copied);
			case MAIN_CHANNELS.PROJECTS_SAVE:
				return Promise.resolve({ dir: copied });
			case MAIN_CHANNELS.PROJECTS_MANIFEST_READ:
				return Promise.resolve(persisted);
			default:
				throw new Error(`Unexpected call ${channel}`);
		}
	});

	await expect(importFiles(library, [], '')).resolves.toEqual([]);
	expect(mocks.importMedia).not.toHaveBeenCalled();
	const importing = importFiles(library, [file], '');
	await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce());
	const save = withTauriProjectTransition(async () => {
		const target = await pickSaveLocation(dir, 'Project');
		expect(target).toBe(copied);
		return saveProject(dir, copied);
	});
	const waitUntil = vi.fn<(promise: Promise<void>) => void>();
	window.dispatchEvent(new CustomEvent('tauri-close-requested', { detail: { waitUntil } }));
	const close = vi.fn();
	const closing = waitUntil.mock.calls[0]![0].then(close);
	await Promise.resolve();
	expect(close).not.toHaveBeenCalled();
	expect(manifestWrite).not.toHaveBeenCalled();
	expect(mocks.call.mock.calls.map(([channel]) => channel)).not.toContain(MAIN_CHANNELS.PROJECTS_PICK_SAVE);
	expect(mocks.nativeFile).not.toHaveBeenCalled();

	dimensions.resolve({ width: 20, height: 30, close: vi.fn() });
	const imported = await importing;
	expect(imported).toHaveLength(1);
	await vi.waitFor(() => expect(manifestWrite).toHaveBeenCalledOnce());
	expect(persisted?.assets[0]).toMatchObject({ path: file.name, source });
	expect(close).not.toHaveBeenCalled();
	expect(mocks.call.mock.calls.map(([channel]) => channel)).not.toContain(MAIN_CHANNELS.PROJECTS_SAVE);
	write.resolve();
	await save;
	await closing;
	unregister();

	const reopened = new AssetLibrary(createProjectFS(copied));
	await reopened.load();
	const restored = await reopened.resolve(file.name);
	expect(restored.source).toBe(source);
	await expect(restored.handle.getFile()).resolves.toBe(file);
	expect(mocks.nativeFile).toHaveBeenCalledExactlyOnceWith(`${copied}/${source}`);
	expect(probe).toHaveBeenCalledOnce();
});

it('migrates absolute media paths and rejects malformed relative paths', async () => {
	const { createProjectFS, projectMediaSource } = await import('./fs');
	const manifest = {
		version: 1, folders: [],
		assets: [{ id: 'clip', path: 'clip.png', source: `${dir}/${source}`, type: 'IMAGE', mimeType: 'image/png' }],
	};
	mocks.call.mockResolvedValue(manifest);
	const fs = createProjectFS(dir);
	expect(await fs.readManifest()).toMatchObject({ assets: [{ source }] });
	expect(manifest.assets[0]?.source).toBe(`${dir}/${source}`);
	expect(projectMediaSource('C:\\Project', 'C:\\Project\\assets\\clip.png')).toBe('assets/clip.png');
	for (const external of [`${dir}-other/${source}`, `${dir}/../${source}`]) {
		expect(projectMediaSource(dir, external)).toBe(external);
		await fs.file(external);
	}
	for (const escaped of ['../clip.png', 'media//clip.png', 'C:clip.png']) {
		expect(() => projectMediaSource(dir, escaped)).toThrow('outside the active project');
		await expect(fs.file(escaped)).rejects.toThrow('outside the active project');
	}
	expect(mocks.nativeFile).toHaveBeenCalledWith(`${dir}-other/${source}`);
	expect(mocks.nativeFile).toHaveBeenCalledWith(`${dir}/../${source}`);
});

it('blocks the Save As picker when a manifest write fails and keeps the library changes', async () => {
	const { createProjectFS } = await import('./fs');
	const { registerTauriDrain } = await import('./pending');
	const { pickSaveLocation } = await import('./host');
	const library = new AssetLibrary(createProjectFS(dir));
	const unregister = registerTauriDrain(() => library.flush(true));
	library.createFolder('Media');
	mocks.call.mockRejectedValueOnce(new Error('Manifest write declined'));

	await expect(pickSaveLocation(dir, 'Project')).rejects.toThrow('Manifest write declined');
	expect(mocks.call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_MANIFEST_WRITE, {
		dir, manifest: { version: 1, folders: ['Media'], assets: [] },
	});
	expect(library.folders().has('Media')).toBe(true);
	unregister();
});

it('handles native reload once after a pending config write succeeds and stops listening on unmount', async () => {
	const { installTauriDesktop } = await import('@/lib/tauri-desktop');
	const listen = vi.fn<NonNullable<Window['__TAURI__']>['event']['listen']>()
		.mockResolvedValue(() => {});
	window.__TAURI__ = { core: { invoke: vi.fn() }, event: { listen } };
	vi.stubGlobal('navigator', { platform: 'MacIntel' });
	await installTauriDesktop();
	expect(listen).toHaveBeenCalledExactlyOnceWith(MAIN_WIRE.EVENT, expect.any(Function));
	const receive = listen.mock.calls[0]![1];
	const request = { channel: 'window:reload-requested', data: null };

	const { ProjectConfig } = await import('@/engine/project-config');
	const { ReloadWindowCommand } = await import('@/components/commands/reload-window');
	const { tauriProjectBusy } = await import('./pending');
	const first = Promise.withResolvers<void>();
	const retry = Promise.withResolvers<void>();
	mocks.call.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
	const config = new ProjectConfig({ get: () => null } as never, dir);
	const saving = config.markInitialized();
	const unmount = createRoot((dispose) => {
		createComponent(ReloadWindowCommand, {});
		return dispose;
	});

	try {
		receive({ payload: { ...request, data: {} } });
		expect(tauriProjectBusy()).toBe(false);
		receive({ payload: request });
		expect(tauriProjectBusy()).toBe(true);
		expect(window.location.reload).not.toHaveBeenCalled();
		first.reject(new Error('Write declined'));
		await saving;
		await setImmediate();
		expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Could not reload app', {
			description: 'Error: Write declined',
		});
		expect(window.location.reload).not.toHaveBeenCalled();
		expect(config.initialized()).toBe(true);

		receive({ payload: request });
		await setImmediate();
		expect(window.location.reload).not.toHaveBeenCalled();
		expect(mocks.call).toHaveBeenCalledTimes(2);
		expect(mocks.call).toHaveBeenLastCalledWith(MAIN_CHANNELS.PROJECTS_CONFIG_WRITE, {
			dir, config: { initialized: true },
		});
		retry.resolve();
		await setImmediate();
		expect(window.location.reload).toHaveBeenCalledOnce();
	} finally {
		unmount();
		first.resolve();
		retry.resolve();
		await saving;
		config.dispose();
	}

	receive({ payload: request });
	await setImmediate();
	expect(window.location.reload).toHaveBeenCalledOnce();
});
