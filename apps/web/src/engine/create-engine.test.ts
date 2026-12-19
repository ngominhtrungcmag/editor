/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';

const { undo, redo } = vi.hoisted(() => ({ undo: vi.fn(), redo: vi.fn() }));
vi.mock('./history', () => ({ getEditHistory: () => ({ undo, redo }) }));
vi.mock('@/lib/db', () => ({}));
vi.mock('animejs', () => ({ cubicBezier: vi.fn(), spring: vi.fn(), steps: vi.fn() }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

afterEach(() => vi.unstubAllGlobals());

it('routes mounted macOS Legacy history once and preserves text and project-switch guards', async () => {
	let emit!: (event: { payload: unknown }) => void;
	vi.stubGlobal('window', Object.assign(new EventTarget(), {
		__orbitalWindowUi: true,
		__LEGACY__: {
			core: { invoke: async (_: string, { request }: { request: { id: string } }) => ({ id: request.id, ok: true, data: null }) },
			event: { listen: async (_: string, handler: typeof emit) => { emit = handler; } },
		},
	}));
	vi.stubGlobal('navigator', { platform: 'MacIntel' });
	const document = { activeElement: null as object | null, execCommand: vi.fn(), fonts: new EventTarget() };
	vi.stubGlobal('document', document);
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal('DOMMatrix', class {});
	vi.stubGlobal('DOMRect', class {});
	vi.stubGlobal('Path2D', class {});
	vi.stubGlobal('HTMLInputElement', class {});
	vi.stubGlobal('HTMLTextAreaElement', class {});
	vi.stubGlobal('HTMLElement', class {});
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

	const { installLegacyDesktop } = await import('@/lib/desktop');
	await installLegacyDesktop();
	const { createEngine } = await import('./create-engine');
	const { shortcutSystem } = await import('./input/shortcuts');
	const { Keys } = await import('./traits');
	const { withLegacyProjectTransition } = await import('@/projects/pending');
	const engine = createEngine('history-test', { audioContext: {} as AudioContext });
	const canvas = Object.assign(new EventTarget(), { getContext: () => null }) as unknown as HTMLCanvasElement;
	engine.mount(canvas);
	engine.mount(canvas);
	const menu = (data: string) => emit({ payload: { channel: 'window:edit-history', data } });
	const press = (key: string, modifiers: KeyboardEventInit = {}, target?: object) => {
		const event = Object.assign(new Event('keydown', { cancelable: true }), { key, metaKey: true, ...modifiers });
		if (target) Object.defineProperty(event, 'target', { value: target });
		return window.dispatchEvent(event);
	};
	try {
		menu('undo');
		menu('redo');
		const keys = engine.world.get(Keys)!;
		keys.held.add('mod');
		keys.held.add('shift');
		expect(press('z', { metaKey: false })).toBe(true);
		expect(press('z')).toBe(false);
		expect(press('Z', { shiftKey: true })).toBe(false);
		expect(keys.pressed.size).toBe(0);
		shortcutSystem(engine.world);
		expect(undo).toHaveBeenCalledTimes(2);
		expect(redo).toHaveBeenCalledTimes(2);
		expect(document.execCommand).not.toHaveBeenCalled();

		const text = new HTMLTextAreaElement();
		document.activeElement = text;
		expect(press('z', {}, text)).toBe(true);
		menu('undo');
		expect(document.execCommand).toHaveBeenCalledExactlyOnceWith('undo');
		document.activeElement = null;

		await withLegacyProjectTransition(async () => {
			expect(press('z')).toBe(false);
			menu('redo');
		});
		expect(undo).toHaveBeenCalledTimes(2);
		expect(redo).toHaveBeenCalledTimes(2);
		expect(document.execCommand).toHaveBeenCalledOnce();
	} finally {
		engine.dispose();
	}
	expect(press('z')).toBe(true);
	menu('redo');
	expect(document.execCommand).toHaveBeenLastCalledWith('redo');
	expect(redo).toHaveBeenCalledTimes(2);
});
