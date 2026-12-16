/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { invokeTauriMain } from "@/lib/tauri-desktop";

const CHUNK_BYTES = 1024 * 1024;

export type PaidMediaImport = {
	projectDir: string;
	projectId: string;
	jobId: string;
	index: number;
	count: number;
};

type ImportRequests = {
	'file:import-open': { name: string; size: number; paid?: PaidMediaImport };
	'file:import-chunk': { id: string; base64: string };
	'file:import-close': { id: string };
	'file:import-abort': { id: string };
};

async function request<C extends keyof ImportRequests>(channel: C, data: ImportRequests[C]): Promise<unknown> {
	const core = window.__TAURI__?.core;
	if (!core) throw new Error('Tauri media import is unavailable.');
	const reply = await invokeTauriMain(core, crypto.randomUUID(), channel, data);
	if (!reply.ok) throw new Error(reply.error);
	return reply.data;
}

function encode(chunk: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error ?? new Error('Could not read the media chunk.'));
		reader.onabort = () => reject(new Error('Media chunk reading was cancelled.'));
		reader.onload = () => {
			const data = reader.result;
			const comma = typeof data === 'string' ? data.indexOf(',') : -1;
			if (typeof data !== 'string' || comma < 0) reject(new Error('Could not encode the media chunk.'));
			else resolve(data.slice(comma + 1));
		};
		reader.readAsDataURL(chunk);
	});
}

/** Sends one browser File in order and returns the native committed path. */
export async function importTauriMedia(file: File, paid?: PaidMediaImport): Promise<string> {
	const opened = await request('file:import-open', { name: file.name, size: file.size, ...(paid && { paid }) }) as { id?: unknown } | null;
	const id = opened?.id;
	if (typeof id !== 'string' || !id) throw new Error('Invalid Tauri media import ID.');
	try {
		for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
			const base64 = await encode(file.slice(offset, offset + CHUNK_BYTES));
			await request('file:import-chunk', { id, base64 });
		}
		const closed = await request('file:import-close', { id }) as { path?: unknown } | null;
		if (typeof closed?.path !== 'string' || !closed.path) throw new Error('Invalid Tauri media import path.');
		return closed.path;
	} catch (error) {
		await request('file:import-abort', { id }).catch(() => {});
		throw error;
	}
}
