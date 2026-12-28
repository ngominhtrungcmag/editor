/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAIN_CHANNELS } from '@desktop-host/main-channels';

import type { World } from 'koota';
import type { EditWriter } from './edits';
import type { ProjectInfo, WriteResult } from './host';

const call = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ipc', () => ({ mainBridge: { call } }));
vi.mock('@/lib/db', () => ({ moveProjectRecord: vi.fn(), rememberProject: vi.fn(), getProjectRecord: vi.fn() }));
vi.mock('@/engine/editor', () => ({ getDocumentEditor: () => ({ restamp: vi.fn() }) }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

const dir = '/draft';
const target = '/projects/Saved';
const project: ProjectInfo = {
	id: 'project', dir: target, name: 'Saved', displayName: 'Saved', draft: false,
	entry: 'index.tsx', modifiedAt: '2026-12-14T00:00:00Z', createdAt: '2026-12-14T00:00:00Z',
};
const localStorage = { getItem: () => null, setItem: vi.fn() };
let writer: EditWriter;
let saveProject: typeof import('./host').saveProject;
let loadLegacyProject: typeof import('./edits').loadLegacyProject;
let createEditWriter: typeof import('./edits').createEditWriter;

beforeEach(async () => {
	vi.resetModules();
	vi.resetAllMocks();
	vi.useFakeTimers();
	vi.stubGlobal('window', Object.assign(new EventTarget(), { __LEGACY__: {}, localStorage, matchMedia: () => new EventTarget() }));
	({ loadLegacyProject, createEditWriter } = await import('./edits'));
	({ saveProject } = await import('./host'));
	writer = createEditWriter(dir, {} as World);
});

afterEach(async () => {
	writer.dispose(true);
	await writer.drain().catch(() => {});
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const edit = (value: number) => writer.push({ kind: 'prop', source: 'index.tsx#clip', name: 'width', value });

it('flushes pending edits on explicit Save without moving the project', async () => {
	const { flushProjectEdits } = await import('./host');
	call.mockResolvedValueOnce({ skipped: [] });
	edit(100);
	await flushProjectEdits(dir);
	expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_WRITE, expect.objectContaining({ dir }));
});

it('flushes source edits before collecting and keeps the original writer on its own folder', async () => {
	const { duplicateProject } = await import('./host');
	call.mockResolvedValueOnce({ skipped: [] }).mockResolvedValueOnce(project).mockResolvedValueOnce({ skipped: [] });
	edit(100);
	await duplicateProject(dir, target, true);
	expect(call).toHaveBeenNthCalledWith(1, MAIN_CHANNELS.PROJECTS_WRITE, expect.objectContaining({ dir }));
	expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_DUPLICATE, { dir, target, collect: true });
	edit(200);
	await writer.drain();
	expect(call).toHaveBeenNthCalledWith(3, MAIN_CHANNELS.PROJECTS_WRITE, expect.objectContaining({ dir }));
});

function requestClose() {
	const waitUntil = vi.fn<(promise: Promise<void>) => void>();
	window.dispatchEvent(new CustomEvent('legacy-close-requested', { detail: { waitUntil } }));
	return waitUntil;
}

it.each([{}, { desktop: {} }])('leaves close requests alone outside Legacy (%j)', async (environment) => {
	writer.dispose();
	await writer.drain();
	vi.stubGlobal('window', Object.assign(new EventTarget(), environment));
	vi.resetModules();
	const edits = await import('./edits');
	writer = edits.createEditWriter(dir, {} as World);
	expect(requestClose()).not.toHaveBeenCalled();
});

it('drains in-flight and debounced edits before saving, then writes late edits at the new path', async () => {
	const firstWrite = Promise.withResolvers<WriteResult>();
	const nativeSave = Promise.withResolvers<ProjectInfo>();
	call.mockReturnValueOnce(firstWrite.promise)
		.mockResolvedValueOnce({ skipped: [] })
		.mockReturnValueOnce(nativeSave.promise)
		.mockResolvedValueOnce({ skipped: [] });

	edit(100);
	await vi.advanceTimersByTimeAsync(120);
	edit(200);
	const saving = saveProject(dir, target);
	expect(call).toHaveBeenCalledTimes(1);

	firstWrite.resolve({ skipped: [] });
	await vi.waitFor(() => expect(call).toHaveBeenNthCalledWith(3, MAIN_CHANNELS.PROJECTS_SAVE, { dir, target }));
	expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_WRITE, {
		dir, edits: [{ kind: 'set', source: 'index.tsx#clip', props: { width: 200 } }],
	});

	edit(300);
	await vi.advanceTimersByTimeAsync(120);
	expect(call).toHaveBeenCalledTimes(3);
	nativeSave.resolve(project);

	await expect(saving).resolves.toEqual(project);
	expect(call).toHaveBeenNthCalledWith(4, MAIN_CHANNELS.PROJECTS_WRITE, {
		dir: target, edits: [{ kind: 'set', source: 'index.tsx#clip', props: { width: 300 } }],
	});
});

it('keeps queued fill and text edits on their unnamed layers when a sibling deletion shifts both IDs', async () => {
	const [first, second, third] = ['index.tsx:2', 'index.tsx:3', 'index.tsx:4'] as const;
	const deletion = Promise.withResolvers<WriteResult>();
	call.mockReturnValueOnce(deletion.promise).mockResolvedValueOnce({ skipped: [] });
	writer.push({ kind: 'remove', source: first });
	await vi.advanceTimersByTimeAsync(120);
	expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_WRITE, {
		dir, edits: [{ kind: 'remove', source: first }],
	});

	writer.push({ kind: 'prop', source: third, name: 'fill', value: 'blue' });
	writer.push({ kind: 'text', source: third, value: 'Third layer' });
	writer.push({ kind: 'prop', source: second, name: 'fill', value: 'red' });
	writer.push({ kind: 'text', source: second, value: 'Second layer' });
	const drained = writer.drain();
	expect(call).toHaveBeenCalledTimes(1);
	deletion.resolve({ skipped: [], ids: { [second]: first, [third]: second } });
	await drained;
	expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_WRITE, {
		dir,
		edits: [
			{ kind: 'set', source: second, props: { fill: 'blue' }, text: 'Third layer' },
			{ kind: 'set', source: first, props: { fill: 'red' }, text: 'Second layer' },
		],
	});
});

it('rebases every queued placement and unroll source against the same write result', async () => {
	const [first, second, third, fourth, fifth, sixth, seventh, eighth, ninth] =
		['index.tsx:2', 'index.tsx:3', 'index.tsx:4', 'index.tsx:5', 'index.tsx:6',
			'index.tsx:7', 'index.tsx:8', 'index.tsx:9', 'index.tsx:10'] as const;
	const deletion = Promise.withResolvers<WriteResult>();
	call.mockReturnValueOnce(deletion.promise).mockResolvedValueOnce({
		skipped: [], unrolled: [sixth], ids: { 'pending:new': 'index.tsx:new', 'pending:copy': 'index.tsx:copy' },
	});
	writer.push({ kind: 'remove', source: first });
	await vi.advanceTimersByTimeAsync(120);

	writer.push({ kind: 'insert', source: 'pending:new', parent: second, before: third, tag: 'text', props: {} });
	writer.push({ kind: 'move', source: fifth, parent: second, before: third });
	writer.push({ kind: 'move', source: fourth, parent: second, before: third });
	writer.push({ kind: 'remove', source: ninth });
	writer.push({ kind: 'remove', source: eighth });
	const copy = { props: {}, pending: 'pending:copy' };
	writer.push({ kind: 'unroll', source: seventh, loop: 'loop', iterations: [{ [seventh]: { props: {} } }, { [seventh]: copy }] });
	deletion.resolve({ skipped: [], ids: {
		[second]: first, [third]: second, [fourth]: third, [fifth]: fourth,
		[seventh]: sixth, [eighth]: seventh, [ninth]: eighth,
	} });
	await writer.drain();
	expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_WRITE, {
		dir,
		edits: [
			{ kind: 'unroll', source: sixth, iterations: [{ [sixth]: { props: {} } }, { [sixth]: copy }] },
			{ kind: 'insert', source: 'pending:new', parent: first, before: second, tag: 'text', props: {} },
			{ kind: 'move', source: fourth, parent: first, before: second },
			{ kind: 'move', source: third, parent: first, before: second },
			{ kind: 'remove', source: eighth },
			{ kind: 'remove', source: seventh },
		],
	});
});

it.each([
	[{ skipped: [], error: 'Source changed on disk' }, 'Source changed on disk'],
	[{ skipped: ['index.tsx#clip (width)'] }, 'skipped 1 source edit'],
])('blocks save when the host rejects or skips an immediate edit', async (result, error) => {
	call.mockResolvedValueOnce(result);
	edit(150);
	await expect(saveProject(dir, target)).rejects.toThrow(error);
	await expect(saveProject(dir, target)).rejects.toThrow(error);
	expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_WRITE, {
		dir, edits: [{ kind: 'set', source: 'index.tsx#clip', props: { width: 150 } }],
	});
});

it('blocks save when the source write IPC rejects', async () => {
	call.mockRejectedValueOnce(new Error('Native write declined'));
	edit(150);
	await expect(saveProject(dir, target)).rejects.toThrow('Native write declined');
	expect(call).toHaveBeenCalledTimes(1);
});

it('keeps failed and queued edits until discard is chosen, then reloads without replaying either', async () => {
	const loadLibrary = vi.fn().mockResolvedValue(undefined);
	call.mockRejectedValueOnce(new Error('Source changed on disk'));
	edit(150);
	await expect(loadLegacyProject(dir, writer, false, () => true, loadLibrary)).resolves.toBe('unsaved-edits');

	edit(200);
	await vi.advanceTimersByTimeAsync(120);
	await expect(loadLegacyProject(dir, writer, false, () => true, loadLibrary)).resolves.toBe('unsaved-edits');
	await expect(saveProject(dir, target)).rejects.toThrow('Source changed on disk');
	expect(loadLibrary).not.toHaveBeenCalled();
	expect(call).toHaveBeenCalledTimes(1);

	const result = { ok: true, code: 'from disk' };
	call.mockResolvedValueOnce(result);
	await expect(loadLegacyProject(dir, writer, true, () => true, loadLibrary)).resolves.toEqual(result);
	expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_COMPILE, { dir });
	expect(loadLibrary).toHaveBeenCalledOnce();
	writer.dispose(true);
	await vi.runAllTimersAsync();
	expect(call).toHaveBeenCalledTimes(2);
	expect(requestClose()).not.toHaveBeenCalled();
});

it('refreshes the config and library only after the changed snapshot is approved', async () => {
	const config = Promise.withResolvers<void>();
	const loadConfig = vi.fn().mockReturnValue(config.promise);
	const loadLibrary = vi.fn().mockResolvedValue(undefined);
	const loadApprovedFiles = async () => { await Promise.all([loadConfig(), loadLibrary()]); };
	const denied = { ok: false, error: 'Approval declined' };
	call.mockResolvedValueOnce(denied);
	await expect(loadLegacyProject(dir, undefined, false, () => true, loadApprovedFiles)).resolves.toEqual(denied);
	expect(loadConfig).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();

	const approval = Promise.withResolvers<{ ok: true; code: string }>();
	call.mockReturnValueOnce(approval.promise);
	const reloading = loadLegacyProject(dir, undefined, false, () => true, loadApprovedFiles);
	await vi.waitFor(() => expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_COMPILE, { dir }));
	expect(loadConfig).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();
	const approved = { ok: true as const, code: 'approved' };
	approval.resolve(approved);
	await vi.waitFor(() => expect(loadConfig).toHaveBeenCalledOnce());
	expect(loadLibrary).toHaveBeenCalledOnce();
	config.resolve();
	await expect(reloading).resolves.toEqual(approved);
});

it('skips the manifest read when an approved reload has been superseded', async () => {
	const approval = Promise.withResolvers<{ ok: true; code: string }>();
	call.mockReturnValueOnce(approval.promise);
	const loadLibrary = vi.fn().mockResolvedValue(undefined);
	let current = true;
	const reloading = loadLegacyProject(dir, undefined, false, () => current, loadLibrary);
	await vi.waitFor(() => expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_COMPILE, { dir }));
	current = false;
	approval.resolve({ ok: true, code: 'superseded' });
	await expect(reloading).resolves.toBeUndefined();
	expect(loadLibrary).not.toHaveBeenCalled();
});

it('leaves native window shortcuts and text editing alone in the mounted editor', async () => {
	vi.doMock('animejs', () => ({ cubicBezier: vi.fn(), spring: vi.fn(), steps: vi.fn() }));
	vi.stubGlobal('localStorage', localStorage);
	vi.stubGlobal('DOMMatrix', class {});
	vi.stubGlobal('DOMRect', class {});
	vi.stubGlobal('Path2D', class {});
	vi.stubGlobal('document', { fonts: new EventTarget() });
	vi.stubGlobal('ResizeObserver', class {
		observe() {}
		disconnect() {}
	});
	vi.stubGlobal('HTMLInputElement', class {});
	vi.stubGlobal('HTMLTextAreaElement', class {});
	vi.stubGlobal('HTMLElement', class {});
	const { createEngine } = await import('@/engine/create-engine');
	const { Keys } = await import('@/engine/traits');
	const canvas = Object.assign(new EventTarget(), { getContext: () => null });
	const engine = createEngine('shortcut-test', { audioContext: {} as AudioContext });
	engine.mount(canvas as unknown as HTMLCanvasElement);
	const press = (key: string, modifiers = {}, target?: object) => {
		const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...modifiers });
		if (target) Object.defineProperty(event, 'target', { value: target });
		return window.dispatchEvent(event);
	};
	try {
		window.__orbitalWindowUi = true;
		for (const key of ['w', 'q']) {
			expect(press(key, { metaKey: true })).toBe(true);
			expect(engine.world.get(Keys)?.pressed.has(key)).toBe(false);
		}
		expect(press('w', { metaKey: true, shiftKey: true })).toBe(false);
		expect(press('Delete', {}, new HTMLInputElement())).toBe(true);
		expect(press('Delete')).toBe(false);
		expect(engine.world.get(Keys)?.pressed.has('delete')).toBe(true);
		window.__orbitalWindowUi = false;
		expect(press('w', { metaKey: true })).toBe(false);
	} finally {
		engine.dispose();
		vi.doUnmock('animejs');
	}
});
