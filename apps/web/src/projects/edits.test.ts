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
vi.mock('@/lib/db', () => ({ moveProjectRecord: vi.fn(), rememberProject: vi.fn() }));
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
let loadTauriProject: typeof import('./edits').loadTauriProject;
let createEditWriter: typeof import('./edits').createEditWriter;

beforeEach(async () => {
	vi.resetModules();
	vi.resetAllMocks();
	vi.useFakeTimers();
	vi.stubGlobal('window', Object.assign(new EventTarget(), { __TAURI__: {}, localStorage }));
	({ loadTauriProject, createEditWriter } = await import('./edits'));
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

function requestClose() {
	const waitUntil = vi.fn<(promise: Promise<void>) => void>();
	window.dispatchEvent(new CustomEvent('tauri-close-requested', { detail: { waitUntil } }));
	return waitUntil;
}

it('registers the close drain immediately for a debounced edit and keeps it through unmount', async () => {
	const write = Promise.withResolvers<WriteResult>();
	call.mockReturnValueOnce(write.promise);
	edit(150);

	const close = requestClose();
	expect(close).toHaveBeenCalledOnce();
	expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_WRITE, {
		dir, edits: [{ kind: 'set', source: 'index.tsx#clip', props: { width: 150 } }],
	});

	writer.dispose();
	const afterUnmount = requestClose();
	expect(afterUnmount).toHaveBeenCalledOnce();
	const settled = vi.fn();
	const closing = Promise.all([close.mock.calls[0][0], afterUnmount.mock.calls[0][0]]).then(settled);
	await vi.advanceTimersByTimeAsync(120);
	expect(settled).not.toHaveBeenCalled();
	write.resolve({ skipped: [] });
	await closing;
	expect(requestClose()).not.toHaveBeenCalled();
});

it('waits for an exiting writer before reporting a failed close drain', async () => {
	const write = Promise.withResolvers<WriteResult>();
	call.mockReturnValueOnce(write.promise).mockRejectedValueOnce(new Error('Native write declined'));
	edit(150);
	writer.dispose();
	const current = createEditWriter(dir, {} as World);
	current.push({ kind: 'prop', source: 'index.tsx#clip', name: 'width', value: 200 });

	const close = requestClose();
	expect(close).toHaveBeenCalledOnce();
	const settled = vi.fn();
	const closing = close.mock.calls[0][0].catch(settled);
	await vi.advanceTimersByTimeAsync(120);
	expect(settled).not.toHaveBeenCalled();
	write.resolve({ skipped: [] });
	await closing;
	expect(settled).toHaveBeenCalledWith(new Error('Native write declined'));
	current.dispose(true);
});

it('waits for a native save and edits queued during it before acknowledging close', async () => {
	const nativeSave = Promise.withResolvers<ProjectInfo>();
	const write = Promise.withResolvers<WriteResult>();
	call.mockReturnValueOnce(nativeSave.promise).mockReturnValueOnce(write.promise);
	const saving = saveProject(dir, target);
	await vi.waitFor(() => expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_SAVE, { dir, target }));

	edit(150);
	const close = requestClose();
	expect(close).toHaveBeenCalledOnce();
	const settled = vi.fn();
	const closing = close.mock.calls[0][0].then(settled);
	await vi.advanceTimersByTimeAsync(120);
	expect(call).toHaveBeenCalledTimes(1);
	expect(settled).not.toHaveBeenCalled();

	nativeSave.resolve(project);
	await vi.waitFor(() => expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_WRITE, {
		dir: target, edits: [{ kind: 'set', source: 'index.tsx#clip', props: { width: 150 } }],
	}));
	expect(settled).not.toHaveBeenCalled();
	write.resolve({ skipped: [] });
	await expect(saving).resolves.toEqual(project);
	await closing;
	expect(settled).toHaveBeenCalledOnce();
});

it.each([{}, { desktop: {} }])('leaves close requests alone outside Tauri (%j)', async (environment) => {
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
	await expect(loadTauriProject(dir, writer, false, () => true, loadLibrary)).resolves.toBe('unsaved-edits');

	edit(200);
	await vi.advanceTimersByTimeAsync(120);
	await expect(loadTauriProject(dir, writer, false, () => true, loadLibrary)).resolves.toBe('unsaved-edits');
	await expect(saveProject(dir, target)).rejects.toThrow('Source changed on disk');
	expect(loadLibrary).not.toHaveBeenCalled();
	expect(call).toHaveBeenCalledTimes(1);

	const result = { ok: true, code: 'from disk' };
	call.mockResolvedValueOnce(result);
	await expect(loadTauriProject(dir, writer, true, () => true, loadLibrary)).resolves.toEqual(result);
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
	await expect(loadTauriProject(dir, undefined, false, () => true, loadApprovedFiles)).resolves.toEqual(denied);
	expect(loadConfig).not.toHaveBeenCalled();
	expect(loadLibrary).not.toHaveBeenCalled();

	const approval = Promise.withResolvers<{ ok: true; code: string }>();
	call.mockReturnValueOnce(approval.promise);
	const reloading = loadTauriProject(dir, undefined, false, () => true, loadApprovedFiles);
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
	const reloading = loadTauriProject(dir, undefined, false, () => current, loadLibrary);
	await vi.waitFor(() => expect(call).toHaveBeenCalledExactlyOnceWith(MAIN_CHANNELS.PROJECTS_COMPILE, { dir }));
	current = false;
	approval.resolve({ ok: true, code: 'superseded' });
	await expect(reloading).resolves.toBeUndefined();
	expect(loadLibrary).not.toHaveBeenCalled();
});

it('blocks edits during a switch while leaving plain Cmd-W and Cmd-Q to the native menu', async () => {
	const { blockTauriProjectShortcut, isNativeWindowShortcut, withTauriProjectSwitch } = await import('./pending');
	window.__orbitalWindowUi = true;
	window.addEventListener('keydown', blockTauriProjectShortcut, true);
	const removeLayer = vi.fn();
	window.addEventListener('keydown', removeLayer);
	const pressDelete = () => window.dispatchEvent(Object.assign(
		new Event('keydown', { cancelable: true }), { key: 'Delete' },
	));
	const persist = Promise.withResolvers<void>();
	const persistProject = vi.fn(() => persist.promise);
	const switching = withTauriProjectSwitch(persistProject).catch((error: unknown) => error);
	await vi.waitFor(() => expect(persistProject).toHaveBeenCalledOnce());
	expect(pressDelete()).toBe(false);
	expect(removeLayer).not.toHaveBeenCalled();
	for (const key of ['w', 'q']) {
		const press = (modifiers = {}) => Object.assign(new Event('keydown', { cancelable: true }), {
			key, metaKey: true, ...modifiers,
		});
		expect(isNativeWindowShortcut(press())).toBe(true);
		expect(window.dispatchEvent(press())).toBe(true);
		for (const modifiers of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: false }]) {
			expect(isNativeWindowShortcut(press(modifiers))).toBe(false);
			expect(window.dispatchEvent(press(modifiers))).toBe(false);
		}
	}
	removeLayer.mockClear();

	persist.reject(new Error('Database unavailable'));
	expect(await switching).toEqual(new Error('Database unavailable'));
	expect(pressDelete()).toBe(true);
	expect(removeLayer).toHaveBeenCalledOnce();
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

it.each(['switch', 'cancel', 'persistence failure'])('holds edit and import guards across picker and %s', async (outcome) => {
	const { rememberProject } = await import('@/lib/db');
	const { openProjectWithPicker } = await import('./host');
	const { trackTauriOperation } = await import('./pending');
	const picker = Promise.withResolvers<ProjectInfo | null>();
	const persist = Promise.withResolvers<Awaited<ReturnType<typeof rememberProject>>>();
	const handoff = Promise.withResolvers<null>();
	const invoke = vi.fn(async (_command: string, { request }: { request: { id: string; channel: string } }) => {
		const responses: Record<string, Promise<unknown>> = {
			'projects:switch': handoff.promise,
		};
		return { id: request.id, ok: true, data: await responses[request.channel] };
	});
	Object.assign(window, { desktop: {}, __TAURI__: { core: { invoke } } });
	call.mockImplementation((channel) => channel === MAIN_CHANNELS.PROJECTS_INIT
		? picker.promise : Promise.resolve({ skipped: [] }));
	vi.mocked(rememberProject).mockReturnValue(persist.promise);
	edit(150);
	const switching = openProjectWithPicker();
	const settled = switching.catch((error: unknown) => error);
	await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
	expect(call).toHaveBeenNthCalledWith(1, MAIN_CHANNELS.PROJECTS_WRITE, {
		dir, edits: [{ kind: 'set', source: 'index.tsx#clip', props: { width: 150 } }],
	});
	expect(call).toHaveBeenNthCalledWith(2, MAIN_CHANNELS.PROJECTS_INIT, { dir: '' });

	picker.resolve(outcome === 'cancel' ? null : project);
	if (outcome !== 'cancel') {
		await vi.waitFor(() => expect(rememberProject).toHaveBeenCalledWith(project, undefined));
		edit(200);
		await expect(trackTauriOperation(async () => {})).rejects.toThrow('current project operation');
		if (outcome === 'persistence failure') {
			persist.reject(new Error('Database unavailable'));
			expect(await settled).toEqual(new Error('Database unavailable'));
			expect(invoke.mock.calls.map(([, { request }]) => request.channel))
				.toEqual(['projects:switch-cancel']);
		} else {
			persist.resolve({ ...project, recordedAt: '', lastOpenedAt: '', cover: null });
			await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
			edit(250);
			await expect(trackTauriOperation(async () => {})).rejects.toThrow('current project operation');
			handoff.resolve(null);
			expect(await switching).toEqual(project);
		}
	} else {
		await expect(switching).resolves.toBeNull();
		expect(rememberProject).not.toHaveBeenCalled();
	}
	await writer.drain();
	expect(call).toHaveBeenCalledTimes(2);
	if (outcome !== 'switch') {
		edit(300);
		await writer.drain();
		expect(call).toHaveBeenCalledTimes(3);
		await expect(trackTauriOperation(async () => 'available')).resolves.toBe('available');
	}
});
