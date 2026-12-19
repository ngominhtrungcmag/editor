/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAIN_CHANNELS } from '@desktop-host/main-channels';

const mocks = vi.hoisted(() => ({
	call: vi.fn(),
	request: vi.fn(),
	forget: vi.fn(),
	getRecord: vi.fn(),
	remember: vi.fn(),
	cancelChat: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock('somoto', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/lib/ipc', () => ({ mainBridge: { call: mocks.call } }));
vi.mock('@/lib/tauri-desktop', () => ({ tauriProjectRequest: mocks.request }));
vi.mock('@/lib/db', () => ({
	forgetProject: mocks.forget,
	getProjectRecord: mocks.getRecord,
	rememberProject: mocks.remember,
}));
vi.mock('@/agent-chat/store', () => ({
	cancelDashboardChat: mocks.cancelChat,
}));

const original = {
	id: 'project-id', name: 'Original', displayName: 'Original', dir: '/previous/Original',
	entry: 'index.tsx', draft: false, modifiedAt: '', createdAt: '',
};
const relocated = { ...original, dir: '/new/Original' };

beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	vi.stubGlobal('window', { __TAURI__: {}, desktop: {}, localStorage: { getItem: () => null, setItem: vi.fn() } });
});
afterEach(() => vi.unstubAllGlobals());

it.each(['cancel', 'wrong-folder', 'handoff-failed'])('keeps the old record when Locate ends with %s', async (outcome) => {
	const { openTauriRecentProject } = await import('./host');
	mocks.call.mockResolvedValueOnce('locate').mockResolvedValueOnce(null);
	mocks.request.mockImplementation(async (channel) => {
		switch (channel) {
			case 'projects:open-recent': return null;
			case 'projects:locate':
				if (outcome === 'wrong-folder') throw new Error('Different project');
				return outcome === 'cancel' ? null : relocated;
			case 'projects:switch': throw new Error('Handoff failed');
			case 'projects:switch-cancel': return null;
			default: throw new Error(`Unexpected request ${channel}`);
		}
	});

	const result = openTauriRecentProject(original);
	if (outcome === 'cancel') await expect(result).resolves.toBeNull();
	else await expect(result).rejects.toThrow();
	expect(mocks.remember).not.toHaveBeenCalled();
	expect(mocks.forget).not.toHaveBeenCalled();
});

it('relinks only after the new document resolves the active project', async () => {
	const { openTauriRecentProject, resolveProject } = await import('./host');
	mocks.call.mockResolvedValueOnce('locate').mockResolvedValueOnce(null);
	mocks.request.mockResolvedValueOnce(null).mockResolvedValueOnce(relocated).mockResolvedValueOnce(null);
	await expect(openTauriRecentProject(original)).resolves.toEqual(relocated);
	expect(mocks.remember).not.toHaveBeenCalled();

	mocks.request.mockResolvedValueOnce(relocated).mockResolvedValueOnce(original.dir);
	await expect(resolveProject(original.id)).resolves.toEqual(relocated);
	expect(mocks.remember).toHaveBeenCalledWith(relocated, undefined, original.dir);
	expect(mocks.request).toHaveBeenLastCalledWith('projects:relink-complete', { dir: relocated.dir });
});

it.each([false, true])('handles a dashboard chat handoff when native activation succeeds=%s', async (success) => {
	const { openTauriRecentProject } = await import('./host');
	const handoff = crypto.randomUUID();
	const switching = Promise.withResolvers<null>();
	const requested = Promise.withResolvers<void>();
	mocks.request.mockImplementation(async (channel: string) => {
		switch (channel) {
			case 'projects:open-recent':
			case 'projects:current': return original;
			case 'projects:switch':
				requested.resolve();
				return switching.promise;
			default: return null;
		}
	});
	const opening = openTauriRecentProject(original, async (_project, stage) => stage(handoff));
	await requested.promise;
	expect(mocks.request).toHaveBeenLastCalledWith('projects:switch', { dir: original.dir, chatHandoff: handoff });
	if (!success) {
		switching.reject(new Error('Handoff cancelled'));
		await expect(opening).rejects.toThrow('Handoff cancelled');
		expect(mocks.cancelChat).toHaveBeenCalledWith(handoff);
		return;
	}
	switching.resolve(null);
	await expect(opening).resolves.toEqual(original);
	expect(mocks.cancelChat).not.toHaveBeenCalled();
});

it.each([true, false])('uses the native init picker and switches only when selected (%s)', async (selected) => {
	const { openProjectWithPicker } = await import('./host');
	mocks.call.mockResolvedValue(selected ? relocated : null);
	await expect(openProjectWithPicker('collection')).resolves.toEqual(selected ? relocated : null);
	expect(mocks.call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_INIT, { dir: '' });
	if (selected) {
		expect(mocks.remember).toHaveBeenCalledWith(relocated, 'collection');
		expect(mocks.request).toHaveBeenCalledExactlyOnceWith('projects:switch', { dir: relocated.dir });
	} else {
		expect(mocks.remember).not.toHaveBeenCalled();
		expect(mocks.request).not.toHaveBeenCalled();
	}
});

it.each([true, false])('switches to an automatically found folder only if Recent has no collision (%s)', async (collision) => {
	const { openTauriRecentProject } = await import('./host');
	mocks.call.mockResolvedValueOnce('locate').mockResolvedValueOnce(relocated);
	mocks.request.mockResolvedValue(null);
	if (collision) mocks.getRecord.mockResolvedValue({ ...relocated, id: 'different-id' });
	const result = openTauriRecentProject(original);
	if (collision) {
		await expect(result).rejects.toThrow('already belongs to another recent project');
		expect(mocks.request).toHaveBeenLastCalledWith('projects:switch-cancel', undefined);
	} else {
		await expect(result).resolves.toEqual(relocated);
		expect(mocks.request).toHaveBeenLastCalledWith('projects:switch', { dir: relocated.dir });
	}
	expect(mocks.call).toHaveBeenLastCalledWith(MAIN_CHANNELS.PROJECTS_FIND_MOVED, { dir: original.dir, id: original.id });
	expect(mocks.request).not.toHaveBeenCalledWith('projects:locate', expect.anything());
	expect(mocks.remember).not.toHaveBeenCalled();
});

it('stops after declining the automatically found project', async () => {
	const { openTauriRecentProject } = await import('./host');
	mocks.call.mockResolvedValueOnce('locate').mockRejectedValueOnce(new Error('Opening the moved project was cancelled.'));
	mocks.request.mockResolvedValueOnce(null);
	await expect(openTauriRecentProject(original)).resolves.toBeNull();
	expect(mocks.request).toHaveBeenCalledExactlyOnceWith('projects:open-recent', expect.objectContaining({ dir: original.dir }));
	expect(mocks.remember).not.toHaveBeenCalled();
});

it('uses manual Locate for records with a legacy folder identity', async () => {
	const { openTauriRecentProject } = await import('./host');
	mocks.call.mockResolvedValueOnce('locate');
	mocks.request.mockResolvedValue(null);
	const legacy = { ...original, legacyIdentity: 'folder-id' };
	await expect(openTauriRecentProject(legacy)).resolves.toBeNull();
	expect(mocks.call).toHaveBeenCalledTimes(1);
	expect(mocks.request).toHaveBeenLastCalledWith('projects:locate', { dir: original.dir, id: original.id, legacyIdentity: 'folder-id' });
});

it('removes a Tauri recent project without a filesystem request', async () => {
	const { deleteProject } = await import('./host');
	await deleteProject(original.dir);
	expect(mocks.forget).toHaveBeenCalledWith(original.dir);
	expect(mocks.call).not.toHaveBeenCalledWith(MAIN_CHANNELS.PROJECTS_DELETE, expect.anything());
	expect(mocks.request).not.toHaveBeenCalled();
});

it.each([false, true])('duplicates after pending writes and switches only from the editor (open: %s)', async (openCopy) => {
	vi.stubGlobal('window', Object.assign(new EventTarget(), window));
	const { duplicateProject } = await import('./host');
	const { registerTauriDrain } = await import('./pending');
	const pending = Promise.withResolvers<void>();
	const draining = Promise.withResolvers<void>();
	const unregister = registerTauriDrain(() => {
		draining.resolve();
		return pending.promise;
	});
	const copy = { ...original, id: 'copy-id', dir: original.dir + '-copy' };
	mocks.getRecord.mockResolvedValue({ ...original, collectionId: 'collection' });
	mocks.request.mockResolvedValueOnce(copy);
	const result = duplicateProject(original.dir, openCopy);
	try {
		await draining.promise;
		expect(mocks.request).not.toHaveBeenCalled();
	} finally {
		pending.resolve();
		await result.finally(unregister);
	}
	await expect(result).resolves.toEqual(copy);
	expect(mocks.request).toHaveBeenNthCalledWith(1, openCopy ? 'projects:duplicate-open' : 'projects:duplicate', expect.objectContaining({ dir: original.dir }));
	expect(mocks.remember).toHaveBeenCalledWith(copy, 'collection');
	if (openCopy) expect(mocks.request).toHaveBeenNthCalledWith(2, 'projects:switch', { dir: copy.dir });
	else expect(mocks.request).toHaveBeenCalledTimes(1);
});

it('requests a native clear for the selected identity and preserves Recent on cancellation', async () => {
	const { clearProjectChatHistory } = await import('./host');
	mocks.request.mockResolvedValueOnce(null);
	const project = { ...original, legacyIdentity: 'original-folder' };
	await expect(clearProjectChatHistory(project)).resolves.toBeNull();
	expect(mocks.request).toHaveBeenCalledExactlyOnceWith('projects:clear-chat-history', {
		dir: project.dir, id: project.id, legacyIdentity: project.legacyIdentity,
	});
	expect(mocks.remember).not.toHaveBeenCalled();
	expect(mocks.forget).not.toHaveBeenCalled();
});

it.each([true, false])('returns the active saved project when Recent succeeds=%s', async (recentWorks) => {
	const { saveProject } = await import('./host');
	const draft = { ...original, draft: true };
	mocks.call.mockResolvedValue(relocated);
	if (!recentWorks) mocks.remember.mockRejectedValue(new Error('Recent unavailable'));

	await expect(saveProject(draft.dir, relocated.dir)).resolves.toEqual(relocated);
	expect(mocks.call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_SAVE, {
		dir: draft.dir, target: relocated.dir,
	});
	expect(mocks.remember).toHaveBeenCalledExactlyOnceWith(relocated, undefined, draft.dir);
	expect(window.localStorage.setItem).toHaveBeenCalledWith('diffusion-studio:projects-root', '/new');
	expect(mocks.toastError).toHaveBeenCalledTimes(recentWorks ? 0 : 1);
});

it('keeps Recent and the save location when native save fails', async () => {
	const { saveProject } = await import('./host');
	mocks.call.mockRejectedValue(new Error('Destination already exists'));

	await expect(saveProject(original.dir, relocated.dir)).rejects.toThrow('Destination already exists');
	expect(mocks.remember).not.toHaveBeenCalled();
	expect(window.localStorage.setItem).not.toHaveBeenCalled();
});
