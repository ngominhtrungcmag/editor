/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';
import { createCapture } from './capture';

import type { Entity, World } from 'koota';

const { compileProject, loadProjectBundle, mount } = vi.hoisted(() => ({
	compileProject: vi.fn(),
	loadProjectBundle: vi.fn(),
	mount: vi.fn(),
}));
vi.mock('@diffusionstudio/reconciler', () => ({ mount }));
vi.mock('@diffusionstudio/runtime', () => ({ Project: {}, Source: {} }));
vi.mock('@/lib/db', () => ({ loadProjectBundle }));
vi.mock('@/projects', () => ({
	compileProject,
	isDesktop: () => !!window.desktop,
	isTauriDesktop: () => '__TAURI__' in window,
}));

const world = { get: () => ({ id: 'project' }) } as unknown as World;
const node = { get: () => undefined } as unknown as Entity;

afterEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
});

it('refuses Tauri capture without an authorized project folder', async () => {
	vi.stubGlobal('window', { __TAURI__: {} });
	loadProjectBundle.mockResolvedValue('cached bundle');
	await expect(createCapture(world, node)).rejects.toThrow('project folder is required');
	expect(compileProject).not.toHaveBeenCalled();
	expect(loadProjectBundle).not.toHaveBeenCalled();
	expect(mount).not.toHaveBeenCalled();
});

it('propagates Tauri compile denial even when a cached bundle exists', async () => {
	vi.stubGlobal('window', { __TAURI__: {} });
	loadProjectBundle.mockResolvedValue('cached bundle');
	compileProject.mockResolvedValue({ ok: false, error: 'Trust declined' });
	await expect(createCapture(world, node, { dir: '/project' })).rejects.toThrow('Trust declined');
	expect(compileProject).toHaveBeenCalledExactlyOnceWith('/project');
	expect(loadProjectBundle).not.toHaveBeenCalled();
	expect(mount).not.toHaveBeenCalled();
});

it.each([{}, { desktop: {} }])('retains cached capture without a folder outside Tauri', async (window) => {
	vi.stubGlobal('window', window);
	loadProjectBundle.mockResolvedValue('cached bundle');
	await expect(createCapture(world, node)).rejects.toThrow('element is not in the project source');
	expect(loadProjectBundle).toHaveBeenCalledExactlyOnceWith('project');
	expect(compileProject).not.toHaveBeenCalled();
});
