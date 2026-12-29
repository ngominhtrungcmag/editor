/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';

const { undo, redo } = vi.hoisted(() => ({ undo: vi.fn(), redo: vi.fn() }));
vi.mock('./history', () => ({ getEditHistory: () => ({ undo, redo, beginGesture: vi.fn(), endGesture: vi.fn() }) }));
vi.mock('@/lib/db', () => ({}));
vi.mock('animejs', () => ({ cubicBezier: vi.fn(), spring: vi.fn(), steps: vi.fn() }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

afterEach(() => vi.unstubAllGlobals());

it('mounts keyboard listeners once and preserves editable-target behavior', async () => {
	vi.stubGlobal('window', Object.assign(new EventTarget(), { __orbitalWindowUi: true, matchMedia: () => new EventTarget() }));
	const document = { activeElement: null as object | null, execCommand: vi.fn(), fonts: new EventTarget() };
	vi.stubGlobal('document', document);
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal('DOMMatrix', class {});
	vi.stubGlobal('DOMRect', class {});
	vi.stubGlobal('Path2D', class {});
	vi.stubGlobal('HTMLInputElement', class {});
	vi.stubGlobal('HTMLTextAreaElement', class {});
	vi.stubGlobal('HTMLElement', class {});
	vi.stubGlobal('HTMLCanvasElement', class {});
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

	const { createEngine } = await import('./create-engine');
	const { shortcutSystem } = await import('./input/shortcuts');
	const { Keys } = await import('./traits');
	const engine = createEngine('history-test', { audioContext: {} as AudioContext });
	const canvas = Object.assign(new EventTarget(), { getContext: () => null }) as unknown as HTMLCanvasElement;
	engine.mount(canvas);
	engine.mount(canvas);
	const press = (key: string, modifiers: KeyboardEventInit = {}, target?: object) => {
		const event = Object.assign(new Event('keydown', { cancelable: true }), { key, metaKey: true, ...modifiers });
		if (target) Object.defineProperty(event, 'target', { value: target });
		return window.dispatchEvent(event);
	};
	try {
		const keys = engine.world.get(Keys)!;
		keys.held.add('mod');
		// Engine keydown handling prevents default for every non-editable key.
		expect(press('z')).toBe(false);
		expect(keys.pressed.size).toBe(1);
		shortcutSystem(engine.world);
		expect(undo).toHaveBeenCalledOnce();
		expect(redo).not.toHaveBeenCalled();
		expect(document.execCommand).not.toHaveBeenCalled();

		keys.pressed.clear();
		keys.held.add('shift');
		expect(press('z', { shiftKey: true })).toBe(false);
		expect(keys.pressed.size).toBe(1);
		shortcutSystem(engine.world);
		expect(redo).toHaveBeenCalledOnce();

		const text = new HTMLTextAreaElement();
		document.activeElement = text;
		// Editable targets bypass the engine keydown handler and leave the event
		// available for the native text control.
		expect(press('z', {}, text)).toBe(true);
		expect(keys.pressed.size).toBe(1);
		expect(undo).toHaveBeenCalledOnce();
		expect(redo).toHaveBeenCalledOnce();
		expect(document.execCommand).not.toHaveBeenCalled();

		// Tab reaches the controls; Space presses one only when the keyboard focused it.
		const control = Object.assign(new HTMLElement(), { matches: () => true });
		keys.pressed.clear();
		expect(press('Tab', { metaKey: false })).toBe(true);
		expect(press(' ', { metaKey: false }, control)).toBe(true);
		expect(press('Enter', { metaKey: false }, control)).toBe(true);
		expect(keys.pressed.size).toBe(0);
		expect(press('Enter', {}, control)).toBe(false);
		window.dispatchEvent(new Event('pointerdown'));
		expect(press(' ', { metaKey: false }, control)).toBe(false);

		// Cmd+C passes through to the browser when text is selected, and is
		// intercepted when the selection is empty/collapsed.
		document.activeElement = null;
		keys.pressed.clear();
		(window as unknown as { getSelection: () => { isCollapsed: boolean; toString: () => string } }).getSelection = () => ({
			isCollapsed: false,
			toString: () => 'copied text',
		});
		expect(press('c')).toBe(true);
		expect(keys.pressed.has('c')).toBe(false);

		(window as unknown as { getSelection: () => { isCollapsed: boolean; toString: () => string } }).getSelection = () => ({
			isCollapsed: true,
			toString: () => '',
		});
		expect(press('c')).toBe(false);
		expect(keys.pressed.has('c')).toBe(true);
	} finally {
		engine.dispose();
	}
	expect(press('z')).toBe(true);
	expect(undo).toHaveBeenCalledOnce();
	expect(redo).toHaveBeenCalledOnce();
});

it('sets, reads, and validates CompositionDefinition on Engine', async () => {
	vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => new EventTarget() }));
	vi.stubGlobal('document', { activeElement: null, fonts: new EventTarget() });
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal('DOMMatrix', class {});
	vi.stubGlobal('DOMRect', class {});
	vi.stubGlobal('Path2D', class {});
	vi.stubGlobal('HTMLInputElement', class {});
	vi.stubGlobal('HTMLTextAreaElement', class {});
	vi.stubGlobal('HTMLElement', class {});
	vi.stubGlobal('HTMLCanvasElement', class {});
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

	const { createEngine } = await import('./create-engine');
	const { FrameRate, createCompositionDefinition } = await import('@orbital/runtime');
	const engine = createEngine('composition-test', { audioContext: {} as AudioContext });

	try {
		expect(engine.getComposition()).toBeNull();

		const valid = createCompositionDefinition({
			id: 'PreviewScene',
			width: 1920,
			height: 1080,
			fps: 24,
			durationInFrames: 240,
			inputProps: { title: 'Preview' },
			assets: { version: 1, folders: [], assets: [] },
		});

		expect(engine.setComposition(valid)).toEqual(valid);
		expect(engine.getComposition()).toEqual(valid);
		expect(engine.world.get(FrameRate)?.value).toBe(24);

		expect(() =>
			engine.setComposition({
				version: 1,
				id: '',
				width: -10,
				height: 1080,
				fps: 24,
				durationInFrames: 10,
				inputProps: {},
				assets: { version: 1, folders: [], assets: [] },
			}),
		).toThrow(/INVALID_ID/);
		expect(engine.getComposition()).toEqual(valid);
	} finally {
		engine.dispose();
	}
});

it('slows down when idle, and draws every frame again on input or playback', async () => {
	let rafCallback: ((ts: number) => void) | undefined;
	vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => new EventTarget() }));
	vi.stubGlobal('document', { activeElement: null, fonts: new EventTarget(), visibilityState: 'visible' });
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	for (const name of ['DOMMatrix', 'DOMRect', 'Path2D', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLElement', 'HTMLCanvasElement']) {
		vi.stubGlobal(name, class {});
	}
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	vi.stubGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
		rafCallback = cb;
		return 1;
	});
	vi.stubGlobal('cancelAnimationFrame', () => {});

	const { createEngine } = await import('./create-engine');
	const { Playback } = await import('@orbital/runtime');
	const engine = createEngine('idle-test', { audioContext: {} as AudioContext });
	let now = 0;
	/** Ticks in `count` display frames, 10 ms apart. */
	const run = (count: number) => {
		const before = engine.frame();
		for (let i = 0; i < count; i++) rafCallback?.(now += 10);
		return engine.frame() - before;
	};

	try {
		engine.mount(Object.assign(new EventTarget(), {
			getContext: () => null,
			getBoundingClientRect: () => ({ left: 0, top: 0 }),
		}) as unknown as HTMLCanvasElement);
		engine.start();
		expect(run(100)).toBe(100);
		run(10);
		expect(run(100)).toBe(10);

		window.dispatchEvent(new Event('wheel'));
		expect(run(50)).toBe(50);
		run(100);
		expect(run(100)).toBe(10);

		// Held still at an edge, a drag keeps scrolling.
		window.dispatchEvent(new Event('pointerdown'));
		run(200);
		expect(run(100)).toBe(100);
		window.dispatchEvent(new Event('pointerup'));
		run(200);
		expect(run(100)).toBe(10);

		// Nothing announces playback started by an agent.
		engine.world.spawn(Playback({ playing: true }));
		run(200);
		expect(run(100)).toBe(100);
	} finally {
		engine.dispose();
	}
});

it('reports buffering diagnostics and holds the last frame instead of rendering a black frame', async () => {
	let rafCallback: ((ts: number) => void) | undefined;
	vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => new EventTarget() }));
	vi.stubGlobal('document', { activeElement: null, fonts: new EventTarget(), visibilityState: 'visible' });
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal('DOMMatrix', class {});
	vi.stubGlobal('DOMRect', class {});
	vi.stubGlobal('Path2D', class {});
	vi.stubGlobal('HTMLInputElement', class {});
	vi.stubGlobal('HTMLTextAreaElement', class {});
	vi.stubGlobal('HTMLElement', class {});
	vi.stubGlobal('HTMLCanvasElement', class {});
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	vi.stubGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
		rafCallback = cb;
		return 1;
	});
	vi.stubGlobal('cancelAnimationFrame', () => {});

	const { createEngine } = await import('./create-engine');
	const { holdRender } = await import('@orbital/runtime');
	const engine = createEngine('buffering-test', { audioContext: {} as AudioContext });

	const clearRect = vi.fn();
	const fillRect = vi.fn();
	const canvas = Object.assign(new EventTarget(), {
		width: 1280,
		height: 720,
		parentElement: null,
		getContext: () => ({
			setTransform: () => {},
			clearRect,
			fillRect,
			save: () => {},
			restore: () => {},
			fillStyle: '#000',
		}),
	}) as unknown as HTMLCanvasElement;

	try {
		engine.mount(canvas);
		const hold = holdRender(engine.world, 'Decoding video', 'media');

		const bufferingDiag = engine.getReadinessDiagnostics();
		expect(bufferingDiag.state).toBe('buffering');
		expect(bufferingDiag.isBuffering).toBe(true);
		expect(bufferingDiag.items[0]).toMatchObject({
			barrier: 'Decoding video',
			category: 'media',
			status: 'pending',
		});

		engine.start();
		rafCallback?.(16);
		expect(clearRect).not.toHaveBeenCalled();
		expect(fillRect).not.toHaveBeenCalled();

		hold.release();
		expect(engine.getReadinessDiagnostics().state).toBe('ready');

		rafCallback?.(32);
		expect(clearRect).toHaveBeenCalledOnce();
		expect(fillRect).toHaveBeenCalledOnce();

		// A tick that throws still leaves the next one scheduled.
		const tick = rafCallback!;
		rafCallback = undefined;
		clearRect.mockImplementationOnce(() => { throw new Error('draw failed'); });
		expect(() => tick(48)).toThrow('draw failed');
		expect(rafCallback).toBe(tick);
	} finally {
		engine.dispose();
	}
});
