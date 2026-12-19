/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { World } from 'koota';

const { undo, redo, zoomBy, zoomTo, getObjectTrack, undoMaskStroke } = vi.hoisted(() => ({
	undo: vi.fn(), redo: vi.fn(), zoomBy: vi.fn(), zoomTo: vi.fn(),
	getObjectTrack: vi.fn(), undoMaskStroke: vi.fn(),
}));
vi.mock('../history', () => ({ getEditHistory: () => ({ undo, redo }) }));
vi.mock(import('../camera'), async (original) => ({ ...await original(), zoomBy, zoomTo }));
vi.mock(import('../object-mask'), async (original) => ({ ...await original(), getObjectTrack, undoMaskStroke }));
vi.mock('@/lib/db', () => ({}));
vi.mock('animejs', () => ({ cubicBezier: vi.fn(), spring: vi.fn(), steps: vi.fn() }));
vi.mock('somoto', () => ({ toast: { error: vi.fn() } }));

beforeEach(() => {
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal('DOMMatrix', class {});
	vi.stubGlobal('DOMRect', class {});
	vi.stubGlobal('Path2D', class {});
	vi.stubGlobal('document', { fonts: new EventTarget() });
	vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

function keydown(key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
	return Object.assign(new Event('keydown', { cancelable: true }), { key, metaKey: true, ...modifiers }) as KeyboardEvent;
}

it('uses each keydown modifier snapshot for history and canvas zoom', async () => {
	const { handleLegacyCanvasKeyDown } = await import('./shortcuts');
	const world = { get: () => undefined } as unknown as World;

	for (const event of [keydown('z'), keydown('Z', { shiftKey: true }), keydown('='), keydown('+'), keydown('-'), keydown('0')]) {
		expect(handleLegacyCanvasKeyDown(world, event)).toBe(true);
		expect(event.defaultPrevented).toBe(true);
	}
	expect(undo).toHaveBeenCalledOnce();
	expect(redo).toHaveBeenCalledOnce();
	expect(zoomBy.mock.calls).toEqual([[world, 1.25], [world, 1.25], [world, 0.8]]);
	expect(zoomTo).toHaveBeenCalledExactlyOnceWith(world, 1);
});

it('takes back mask strokes before canvas edits and leaves other key routes alone', async () => {
	const { handleLegacyCanvasKeyDown } = await import('./shortcuts');
	const { ToolType } = await import('@orbital/runtime');
	const world = { get: () => ({ value: ToolType.OBJECT_MASK }) } as unknown as World;
	getObjectTrack.mockReturnValueOnce({ status: 'seeded', strokes: [{}] });

	handleLegacyCanvasKeyDown(world, keydown('z'));
	expect(undoMaskStroke).toHaveBeenCalledExactlyOnceWith(world);
	for (const event of [keydown('z', { repeat: true }), keydown('z', { isComposing: true })]) {
		expect(handleLegacyCanvasKeyDown(world, event)).toBe(true);
		expect(event.defaultPrevented).toBe(true);
	}
	const claimed = keydown('z');
	claimed.preventDefault();
	handleLegacyCanvasKeyDown(world, claimed);
	const bareZ = keydown('z', { metaKey: false });
	expect(handleLegacyCanvasKeyDown(world, bareZ)).toBe(true);
	expect(bareZ.defaultPrevented).toBe(false);
	const nativeZoom = keydown('≠', { altKey: true, code: 'Equal' });
	expect(handleLegacyCanvasKeyDown(world, nativeZoom)).toBe(true);
	expect(nativeZoom.defaultPrevented).toBe(false);
	expect(handleLegacyCanvasKeyDown(world, keydown('v'))).toBe(false);
	expect(undo).not.toHaveBeenCalled();
	expect(undoMaskStroke).toHaveBeenCalledOnce();
	expect(zoomBy).not.toHaveBeenCalled();
});
