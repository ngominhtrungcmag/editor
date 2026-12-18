/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { importTauriMedia, writeTauriAsset } from './tauri-media-import';

const chunkBytes = 1024 * 1024;
const selected = new File([new Uint8Array(17 * chunkBytes + 1)], 'clip.mp4');

const invoke = vi.fn();
beforeEach(() => {
	invoke.mockReset();
	vi.stubGlobal('window', { __TAURI__: { core: { invoke } } });
	vi.stubGlobal('FileReader', class {
		result?: string;
		onload?: () => void;
		async readAsDataURL(chunk: Blob) {
			const bytes = Buffer.from(await chunk.arrayBuffer());
			this.result = 'data:application/octet-stream;base64,' + bytes.toString('base64');
			this.onload?.();
		}
	});
});
afterEach(() => vi.unstubAllGlobals());

it('streams a file larger than 16 MiB in order, awaiting each chunk and the commit', async () => {
	const sent: number[] = [];
	const firstAck = Promise.withResolvers<void>();
	const commit = Promise.withResolvers<void>();
	invoke.mockImplementation(async (command, { request: { id, channel, data } }) => {
		expect(command).toBe('main_request');
		switch (channel) {
			case 'file:import-open':
				expect(data).toEqual({ name: selected.name, size: selected.size });
				return { id, ok: true, data: { id: 'import' } };
			case 'file:import-chunk':
				expect(data.id).toBe('import');
				sent.push(Buffer.from(data.base64, 'base64').length);
				if (sent.length === 1) await firstAck.promise;
				return { id, ok: true, data: null };
			case 'file:import-close':
				expect(data).toEqual({ id: 'import' });
				await commit.promise;
				return { id, ok: true, data: { path: '/project/assets/clip.mp4' } };
			default:
				throw new Error('Unexpected import message');
		}
	});

	const done = vi.fn();
	const importing = importTauriMedia(selected).then(done);
	await vi.waitFor(() => expect(sent).toEqual([chunkBytes]));
	firstAck.resolve();
	await vi.waitFor(() => expect(invoke.mock.lastCall?.[1].request.channel).toBe('file:import-close'));
	expect(sent).toEqual([...Array(17).fill(chunkBytes), 1]);
	expect(done).not.toHaveBeenCalled();
	commit.resolve();
	await importing;
	expect(done).toHaveBeenCalledExactlyOnceWith('/project/assets/clip.mp4');
});

it('aborts a staged import when the host rejects a chunk', async () => {
	invoke.mockImplementation((_command, { request: { id, channel } }) => {
		if (channel === 'file:import-open') return { id, ok: true, data: { id: 'import' } };
		if (channel === 'file:import-chunk') return { id, ok: false, error: 'Write failed' };
		return { id, ok: true, data: null };
	});
	await expect(importTauriMedia(new File(['x'], 'clip.mp4'))).rejects.toThrow('Write failed');
	expect(invoke.mock.calls.map(([, { request }]) => request.channel)).toEqual([
		'file:import-open', 'file:import-chunk', 'file:import-abort',
	]);
});

it('sends no bytes or abort after a denied native confirmation', async () => {
	invoke.mockImplementation((_command, { request: { id } }) => ({ id, ok: false, error: 'Import declined' }));
	await expect(importTauriMedia(selected)).rejects.toThrow('Import declined');
	expect(invoke).toHaveBeenCalledOnce();
});

it('writes binary data to the scoped destination in bounded chunks before closing', async () => {
	const bytes = new Uint8Array(chunkBytes + 1).fill(0x80);
	bytes[0] = 0;
	bytes[chunkBytes] = 0xff;
	const chunks: Buffer[] = [];
	invoke.mockImplementation((_command, { request: { id, channel, data } }) => {
		if (channel === 'file:write-open') {
			expect(data).toEqual({ dir: '/project', path: 'assets/masks/video.mask', size: bytes.length });
			return { id, ok: true, data: { id: 'write' } };
		}
		expect(data.id).toBe('write');
		if (channel === 'file:write-chunk') chunks.push(Buffer.from(data.base64, 'base64'));
		if (channel === 'file:write-close') expect(chunks.map((chunk) => chunk.length)).toEqual([chunkBytes, 1]);
		return { id, ok: true, data: null };
	});
	await writeTauriAsset('/project', 'assets/masks/video.mask', new Blob([bytes]));
	expect(Buffer.concat(chunks).equals(Buffer.from(bytes))).toBe(true);
	expect(invoke.mock.lastCall?.[1].request.channel).toBe('file:write-close');
});

it.each(['file:write-chunk', 'file:write-close'])('aborts an asset write when %s fails', async (failure) => {
	invoke.mockImplementation((_command, { request: { id, channel } }) => {
		if (channel === 'file:write-open') return { id, ok: true, data: { id: 'write' } };
		if (channel === failure) return { id, ok: false, error: 'Write failed' };
		return { id, ok: true, data: null };
	});
	await expect(writeTauriAsset('/project', 'assets/video.mask', new Blob(['x']))).rejects.toThrow('Write failed');
	expect(invoke.mock.lastCall?.[1].request).toMatchObject({ channel: 'file:write-abort', data: { id: 'write' } });
});
