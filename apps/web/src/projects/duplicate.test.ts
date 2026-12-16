/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	request: vi.fn(),
	getRecord: vi.fn(),
	remember: vi.fn(),
}));

vi.mock('@/lib/tauri-desktop', () => ({ tauriProjectRequest: mocks.request }));
vi.mock('@/lib/db', () => ({
	getProjectRecord: mocks.getRecord,
	rememberProject: mocks.remember,
}));

const dir = '/projects/original';

beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	vi.stubGlobal('window', Object.assign(new EventTarget(), {
		__TAURI__: {}, desktop: {}, localStorage: { getItem: () => null },
	}));
});
afterEach(() => vi.unstubAllGlobals());

it('leaves recents and the editor alone when dashboard duplication is cancelled', async () => {
	const { duplicateProject } = await import('./host');
	mocks.getRecord.mockResolvedValue({ dir, id: 'original-id', collectionId: 'collection' });
	mocks.request.mockResolvedValueOnce(null);

	await expect(duplicateProject(dir)).resolves.toBeNull();
	expect(mocks.request.mock.calls).toEqual([['projects:duplicate', expect.objectContaining({ dir, id: 'original-id' })]]);
	expect(mocks.remember).not.toHaveBeenCalled();
});

it.each([false, true])('does not duplicate when a pending write fails (open: %s)', async (openCopy) => {
	const { duplicateProject } = await import('./host');
	const { registerTauriDrain } = await import('./pending');
	const failure = new Error('Project write failed');
	const unregister = registerTauriDrain(() => Promise.reject(failure));
	try {
		await expect(duplicateProject(dir, openCopy)).rejects.toBe(failure);
		expect(mocks.request).not.toHaveBeenCalled();
		expect(mocks.remember).not.toHaveBeenCalled();
	} finally {
		unregister();
	}
});

it('clears the switch candidate when native draft duplication fails', async () => {
	const { duplicateProject } = await import('./host');
	const failure = new Error('Project files changed on disk');
	mocks.request.mockRejectedValueOnce(failure).mockResolvedValueOnce(null);

	await expect(duplicateProject(dir, true)).rejects.toBe(failure);
	expect(mocks.request.mock.calls).toEqual([
		['projects:duplicate-open', { dir, id: '' }],
		['projects:switch-cancel', undefined],
	]);
	expect(mocks.remember).not.toHaveBeenCalled();
});
