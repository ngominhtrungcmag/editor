/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';
import { AssetId, Audio, Caption, Workarea } from '@diffusionstudio/runtime';
import { createEncoder } from '@diffusionstudio/encoder';
import { toast } from 'somoto';
import { byokOnly } from '@/lib/byok-mode';
import { invokeTauriMain } from '@/lib/tauri-desktop';
import { uploadFile } from '@/lib/uploads';
import { createCapture } from '../capture';
import { getDocumentEditor } from '../editor';
import { generateCaptions } from './captions';

import type { Entity, World } from 'koota';

vi.mock('@diffusionstudio/runtime', () => ({
	AssetId: Symbol(), Audio: Symbol(), Caption: Symbol(), Hidden: Symbol(),
	Library: Symbol(), Muted: Symbol(), Paint: Symbol(), PaintType: { VIDEO: 'video' },
	Shimmering: Symbol(), Workarea: Symbol(),
	getEntityTree: (_world: unknown, scene: { children: unknown[] }) => scene.children,
}));
vi.mock('@diffusionstudio/assets', () => ({ assetName: vi.fn() }));
vi.mock('@diffusionstudio/reconciler', () => ({ Captions: vi.fn() }));
vi.mock('@diffusionstudio/encoder', () => ({ createEncoder: vi.fn() }));
vi.mock('somoto', () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn(), error: vi.fn() }) }));
vi.mock('@/lib/byok-mode', () => ({ byokOnly: vi.fn() }));
vi.mock('@/lib/tauri-desktop', () => ({ isTauriDesktop: () => true, invokeTauriMain: vi.fn() }));
vi.mock('@/lib/ipc', () => ({ mainBridge: { call: vi.fn() } }));
vi.mock('@/lib/jobs', () => ({ runJob: vi.fn(), jobFailure: vi.fn() }));
vi.mock('@/lib/uploads', () => ({ uploadFile: vi.fn() }));
vi.mock('../capture', () => ({ createCapture: vi.fn() }));
vi.mock('../editor', () => ({ getDocumentEditor: vi.fn() }));
vi.mock('./shimmer', () => ({ shimmer: vi.fn() }));

afterEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

it.each([false, true])('runs Tauri Auto Captions with a mode change during encoding: %s', async (modeChanged) => {
	vi.mocked(byokOnly).mockReturnValue(true);
	const audio = { has: (trait: unknown) => trait === Audio || trait === AssetId };
	const captions = { has: (trait: unknown) => trait === Caption };
	const scene = { has: () => false, children: [audio, captions] } as unknown as Entity;
	const asset = { path: 'Captions 1.json' };
	const store = vi.fn((_blob: Blob) => Promise.resolve(asset));
	const library = { list: () => [], store, update: () => asset };
	const world = { get: () => library } as unknown as World;
	const editProperty = vi.fn();
	const editor = { deselect: vi.fn(), editProperty, select: vi.fn() };
	vi.mocked(getDocumentEditor).mockReturnValue(editor as unknown as ReturnType<typeof getDocumentEditor>);
	const remove = vi.fn();
	vi.mocked(createCapture).mockResolvedValue({ node: { remove }, world, dispose: vi.fn() } as unknown as Awaited<ReturnType<typeof createCapture>>);
	vi.mocked(createEncoder).mockResolvedValue({
		render: async () => {
			if (modeChanged) vi.mocked(byokOnly).mockReturnValue(false);
			return { type: 'success', data: Uint8Array.of(1, 2) };
		},
	} as unknown as Awaited<ReturnType<typeof createEncoder>>);
	vi.stubGlobal('window', { __TAURI__: { core: {} } });
	vi.mocked(invokeTauriMain).mockResolvedValue({
		id: 'reply', ok: true, data: { segments: [{ start: 0, end: 1, text: 'hi' }] },
	});

	await generateCaptions(world, scene, '/project');

	expect(uploadFile).not.toHaveBeenCalled();
	if (modeChanged) {
		expect(invokeTauriMain).not.toHaveBeenCalled();
		expect(editProperty).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalled();
		return;
	}
	expect(remove).toHaveBeenCalledWith(Workarea);
	expect(createEncoder).toHaveBeenCalledWith(world, {
		format: 'mp4', video: { enabled: false }, audio: { enabled: true, codec: 'aac', sampleRate: 24000 },
	});
	expect(invokeTauriMain).toHaveBeenCalledWith({}, expect.any(String), 'apple-ai:run', {
		id: expect.any(String), tool: { tool: 'transcribe', mediaType: 'audio/mp4', bytes: 'AQI=' },
	});
	expect(editProperty).toHaveBeenCalledWith(captions, 'src', asset.path);
	expect(await store.mock.calls[0]?.[0].text()).toBe(JSON.stringify([
		{ text: 'hi', words: [{ text: 'hi', start: 0, end: 1 }] },
	]));
});
