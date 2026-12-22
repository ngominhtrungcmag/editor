/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';
import { Project } from '@orbital/runtime';
import { createCapture } from './capture';

import type { Entity, World } from 'koota';

const { compileProject, loadProjectBundle, mount } = vi.hoisted(() => {
	vi.stubGlobal('DOMMatrix', class {});
	return {
		compileProject: vi.fn(),
		loadProjectBundle: vi.fn(),
		mount: vi.fn(),
	};
});
vi.mock('@orbital/reconciler', () => ({ mount }));
vi.mock('@orbital/runtime', async (importOriginal) => await importOriginal<typeof import('@orbital/runtime')>());
vi.mock('@/lib/db', () => ({ loadProjectBundle }));
vi.mock('@/projects', () => ({
	compileProject,
	isDesktop: () => !!window.desktop,
	isLegacyDesktop: () => '__LEGACY__' in window,
}));

const world = {
	get: (trait: unknown) => (trait === Project ? { id: 'project' } : undefined),
} as unknown as World;
const node = { get: () => undefined } as unknown as Entity;

afterEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
});

it('refuses Legacy capture without an authorized project folder', async () => {
	vi.stubGlobal('window', { __LEGACY__: {} });
	loadProjectBundle.mockResolvedValue('cached bundle');
	await expect(createCapture(world, node)).rejects.toThrow('project folder is required');
	expect(compileProject).not.toHaveBeenCalled();
	expect(loadProjectBundle).not.toHaveBeenCalled();
	expect(mount).not.toHaveBeenCalled();
});

it('propagates Legacy compile denial even when a cached bundle exists', async () => {
	vi.stubGlobal('window', { __LEGACY__: {} });
	loadProjectBundle.mockResolvedValue('cached bundle');
	compileProject.mockResolvedValue({ ok: false, error: 'Trust declined' });
	await expect(createCapture(world, node, { dir: '/project' })).rejects.toThrow('Trust declined');
	expect(compileProject).toHaveBeenCalledExactlyOnceWith('/project');
	expect(loadProjectBundle).not.toHaveBeenCalled();
	expect(mount).not.toHaveBeenCalled();
});

it.each([{}, { desktop: {} }])('retains cached capture without a folder outside Legacy', async (window) => {
	vi.stubGlobal('window', window);
	loadProjectBundle.mockResolvedValue('cached bundle');
	await expect(createCapture(world, node)).rejects.toThrow('element is not in the project source');
	expect(loadProjectBundle).toHaveBeenCalledExactlyOnceWith('project');
	expect(compileProject).not.toHaveBeenCalled();
});

it('blocks invalid composition contract before compiling or mounting', async () => {
	vi.stubGlobal('window', {});
	const invalidContract = {
		version: 2,
		id: '',
		width: 0,
		height: 720,
		fps: 30,
		durationInFrames: 90,
		inputProps: {},
		assets: { version: 1, folders: [], assets: [] },
	};

	await expect(
		createCapture(world, node, { composition: invalidContract as never }),
	).rejects.toThrow(/INVALID_CONTRACT_VERSION/);
	expect(compileProject).not.toHaveBeenCalled();
	expect(loadProjectBundle).not.toHaveBeenCalled();
	expect(mount).not.toHaveBeenCalled();
});

it('propagates valid composition contract to the capture world and returned Capture', async () => {
	vi.stubGlobal('window', {});
	vi.stubGlobal('document', {
		createElement: () => ({ width: 0, height: 0, style: { cssText: '' }, getContext: () => ({}), remove: () => {} }),
		body: { appendChild: () => {} },
	});

	const {
		Composition, FrameRate, Source, createCompositionDefinition, createRuntimeWorld,
	} = await import('@orbital/runtime');

	const sourceWorld = createRuntimeWorld('contract-prop');
	const sourceNode = sourceWorld.spawn(Source({ value: 'scene-stamp' }));
	const validContract = createCompositionDefinition({
		id: 'MainScene',
		width: 1280,
		height: 720,
		fps: 60,
		durationInFrames: 180,
		inputProps: { title: 'Test' },
		assets: { version: 1, folders: [], assets: [] },
	});

	loadProjectBundle.mockResolvedValue('compiled-bundle');
	mount.mockImplementation((_code: string, targetWorld: World) => {
		targetWorld.spawn(Source({ value: 'scene-stamp' }));
		return { dispose: vi.fn(), inspect: [] };
	});

	const capture = await createCapture(sourceWorld, sourceNode, { composition: validContract });
	try {
		expect(capture.composition).toEqual(validContract);
		expect(capture.world.get(Composition)).toEqual(validContract);
		expect(capture.world.get(FrameRate)?.value).toBe(60);
	} finally {
		capture.dispose();
		// A cancellation path and its owner can both attempt cleanup. The capture
		// world must release its mounted tree and decoders only once.
		expect(() => capture.dispose()).not.toThrow();
		sourceWorld.destroy();
	}
});
