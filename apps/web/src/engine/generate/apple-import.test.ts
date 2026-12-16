/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, expect, it, vi } from 'vitest';
import { Library, Root } from '@diffusionstudio/runtime';
import { appleRemoveBackground, appleSpeak, appleUpscale } from '@/lib/apple-ai';
import { isTauriDesktop } from '@/lib/tauri-desktop';
import { tauriImportFor } from '@/projects/fs';
import { generate, removeBackgroundLocally, upscaleLocally } from './run';

import type { Asset, AssetLibrary } from '@diffusionstudio/assets';
import type { World } from 'koota';

vi.mock('@diffusionstudio/runtime', () => ({
	Library: Symbol(), Root: Symbol(), Source: Symbol(), getCameraMatrix: vi.fn(), revealRect: vi.fn(),
}));
vi.mock('@diffusionstudio/reconciler', () => ({}));
vi.mock('@/lib/apple-ai', () => ({ appleRemoveBackground: vi.fn(), appleSpeak: vi.fn(), appleUpscale: vi.fn() }));
vi.mock('@/lib/byok', () => ({ byokErrorCode: vi.fn(), runByok: vi.fn() }));
vi.mock('@/lib/jobs', () => ({}));
vi.mock('@/lib/uploads', () => ({}));
vi.mock('@/lib/tauri-desktop', () => ({ isTauriDesktop: vi.fn() }));
vi.mock('@/projects/fs', () => ({ tauriImportFor: vi.fn() }));
vi.mock('../editor', () => ({
	getDocumentEditor: () => ({ reportEdit: vi.fn(), insertElement: () => [], remove: vi.fn() }),
}));
vi.mock('./media', () => ({}));
vi.mock('./placement', () => ({ findPlacement: () => ({ x: 0, y: 0 }), PLACEMENT_GAP: 10 }));
vi.mock('./placeholder', () => ({}));

const bytes = Uint8Array.of(1, 2, 3);
const input = { path: 'Photos/cat.png', mimeType: 'image/png' } as Asset;
const image = new Blob([bytes], { type: 'image/png' });
const nativeSource = 'assets/generated.png';

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(isTauriDesktop).mockReturnValue(true);
	vi.mocked(appleSpeak).mockResolvedValue(bytes);
	vi.mocked(appleUpscale).mockResolvedValue(bytes);
	vi.mocked(appleRemoveBackground).mockResolvedValue(bytes);
});

function setup(path: string) {
	const asset = { path } as Asset;
	const nativeImport = vi.fn(async (file: File) => file);
	const importAssets = vi.fn().mockResolvedValue({ assets: [asset], failed: [] });
	const store = vi.fn().mockResolvedValue(asset);
	const update = vi.fn().mockReturnValue(asset);
	const library = { fs: {}, import: importAssets, store, update } as unknown as AssetLibrary;
	vi.mocked(tauriImportFor).mockReturnValue(async (file, register) => {
		await nativeImport(file);
		return register(nativeSource);
	});
	const root = { get: () => ({ value: {} }) };
	const world = { isInitialized: true, get: (trait: unknown) => trait === Library ? library : trait === Root ? root : undefined } as unknown as World;
	const controller = new AbortController();
	const byok = { provider: 'apple' as const, projectDir: '/project', signal: controller.signal, onUpdate: vi.fn(), onError: vi.fn() };
	return { asset, library, nativeImport, importAssets, store, update, world, controller, byok };
}

const speech = { model: 'apple-speech', prompt: 'Hello', voice: 'en-US' };
const audioOutput = { kind: 'audio' as const, count: 1, size: { width: 10, height: 10 }, title: 'Speech failed' };
const upscale = { model: 'apple-upscale', scale: 2, images: [input.path] };

it.each([
	['Apple speech.wav', 'audio/wav', audioOutput, speech, speech],
	['Apple upscale.png', 'image/png', { ...audioOutput, kind: 'image' as const },
		{ ...upscale, images: [{ bytes, mediaType: image.type, src: input.path }] }, upscale],
] as const)('imports %s and records the Apple job and rerun input', async (name, mime, output, request, metadata) => {
	const { asset, nativeImport, importAssets, store, update, world, byok } = setup(name);
	await generate(world, output, { ...byok, input: request });

	expect(nativeImport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name, type: mime }));
	expect(new Uint8Array(await nativeImport.mock.calls[0]![0].arrayBuffer())).toEqual(bytes);
	expect(importAssets).toHaveBeenCalledExactlyOnceWith([nativeSource], { folder: '', name });
	const job = byok.onUpdate.mock.calls[0]?.[0];
	expect(job).toMatchObject({ status: 'running', projectDir: '/project', input: metadata });
	expect(update).toHaveBeenCalledExactlyOnceWith(asset, { job: job.id, byok: metadata });
	expect(byok.onUpdate).toHaveBeenLastCalledWith({ ...job, status: 'succeeded', assets: [{ filename: name, src: name }] });
	expect(byok.onError).not.toHaveBeenCalled();
	expect(store).not.toHaveBeenCalled();
});

it.each([
	['cat (no background).png', removeBackgroundLocally, appleRemoveBackground, undefined],
	['cat (upscaled).png', upscaleLocally('/project', 2), appleUpscale, upscale],
] as const)('imports %s and skips import if canceled before saving', async (name, run, tool, metadata) => {
	const { asset, library, nativeImport, importAssets, store, update, controller } = setup(name);
	await expect(run(library, input, image)).resolves.toBe(asset);
	expect(nativeImport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name, type: 'image/png' }));
	expect(importAssets).toHaveBeenCalledExactlyOnceWith([nativeSource], { folder: '', name });
	if (metadata) expect(update).toHaveBeenCalledExactlyOnceWith(asset, { byok: metadata });
	else expect(update).not.toHaveBeenCalled();

	vi.mocked(tool).mockImplementationOnce(async () => {
		controller.abort();
		return bytes;
	});
	await expect(run(library, input, image, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
	expect(nativeImport).toHaveBeenCalledTimes(1);
	expect(store).not.toHaveBeenCalled();
});

it.each(['', 'application/octet-stream', 'image/png'])('passes the PNG MIME to Apple image tools when the file type is %j', async (type) => {
	const { library, controller } = setup('result.png');
	const file = new File([bytes], 'cat.png', { type });
	await removeBackgroundLocally(library, input, file, controller.signal);
	await upscaleLocally('/project', 2)(library, input, file, controller.signal);

	expect(appleRemoveBackground).toHaveBeenCalledExactlyOnceWith(bytes, 'image/png', controller.signal);
	expect(appleUpscale).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'image/png' }), 2, controller.signal);
	const [upscaleInput] = vi.mocked(appleUpscale).mock.calls[0]!;
	expect(new Uint8Array(await upscaleInput.arrayBuffer())).toEqual(bytes);
});

it('reports a canceled speech job without importing bytes', async () => {
	const { nativeImport, store, update, world, controller, byok } = setup('Apple speech.wav');
	vi.mocked(appleSpeak).mockImplementationOnce(async () => {
		controller.abort();
		return bytes;
	});
	await generate(world, audioOutput, { ...byok, input: speech });

	expect(byok.onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'canceled', assets: [] }));
	expect(byok.onError).not.toHaveBeenCalled();
	expect(nativeImport).not.toHaveBeenCalled();
	expect(store).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
});

it('reports native import failure without storing or attaching job metadata', async () => {
	const { nativeImport, importAssets, store, update, world, byok } = setup('Apple speech.wav');
	nativeImport.mockRejectedValueOnce(new Error('Import declined'));
	await generate(world, audioOutput, { ...byok, input: speech });

	expect(byok.onError).toHaveBeenCalledExactlyOnceWith('Import declined', undefined);
	expect(byok.onUpdate).toHaveBeenCalledTimes(1);
	expect(importAssets).not.toHaveBeenCalled();
	expect(store).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
});

it('keeps the Electron background-removal save on the library writer', async () => {
	vi.mocked(isTauriDesktop).mockReturnValue(false);
	const { asset, library, nativeImport, store } = setup('cat (no background).png');
	await expect(removeBackgroundLocally(library, input, new Blob([bytes]))).resolves.toBe(asset);

	expect(appleRemoveBackground).toHaveBeenCalledExactlyOnceWith(bytes, '', undefined);
	expect(store).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'image/png' }), { name: asset.path });
	expect(nativeImport).not.toHaveBeenCalled();
});
