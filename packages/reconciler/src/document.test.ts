/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Cache, ChildOf, Computed, Delay, FrameRate, Host, ItemIndex, Mode, MotionBlur, Position, Tickers, Trim, VideoDecoderHandle, batchMountChildren, createRuntimeWorld, getEntityChildren, getParentEntity, playbackSystem, removeChild, store } from '@orbital/runtime';
import { IsExcluded } from 'koota';
import { createEffect, createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createRuntimeDocument, getRuntimeDocument } from './document';
import { useTicker, withDocument } from './renderer';

import type { SceneNode, VideoDecoderInstance } from '@orbital/runtime';
import type { Entity } from 'koota';

// The runtime's render module constructs an identity matrix at import time.
vi.hoisted(() => vi.stubGlobal('DOMMatrix', class {}));
// Node resolves Solid's server build, whose effects never run.
vi.mock('solid-js', () => vi.importActual<typeof import('solid-js')>('solid-js/dist/solid.js'));

let world: ReturnType<typeof createRuntimeWorld>;
let doc: ReturnType<typeof createRuntimeDocument>;

beforeEach(() => {
	class Text {
		remove() {}
	}
	vi.stubGlobal('Text', Text);
	vi.stubGlobal('Element', class {});
	vi.stubGlobal('HTMLElement', class {});
	vi.stubGlobal('HTMLCanvasElement', class {});
	vi.stubGlobal('HTMLImageElement', class {});
	vi.stubGlobal('document', { createTextNode: () => new Text() });
	world = createRuntimeWorld('sibling-indices');
	doc = createRuntimeDocument(world);
});

afterEach(() => {
	world.destroy();
	vi.unstubAllGlobals();
});

function expectChildren(parent: SceneNode, ...children: SceneNode[]) {
	expect(parent.children.map((child) => child.entity)).toEqual(children.map((child) => child.entity));
	expect(store(world, Cache).children[parent.entity.id()] ?? []).toEqual(
		children.filter((child) => child.native).map((child) => child.entity),
	);
}

it('attaches the first child before adding and writing its default index', () => {
	const parent = doc.createElement('Group');
	const child = doc.createElement('Rect');
	doc.insertNode(doc.stage, parent);
	const events: string[] = [];
	world.onAdd(ChildOf(parent.entity), () => events.push('attach'));
	world.onAdd(ItemIndex, () => events.push('add index'));
	world.onChange(ItemIndex, (entity) => {
		expect(entity).toBe(child.entity);
		expect(entity.get(ItemIndex)?.value).toBe(0);
		expectChildren(parent, child);
		events.push('change index');
	});

	doc.insertNode(parent, child);

	expect(events).toEqual(['attach', 'add index', 'change index']);
});

it('skips redundant sibling index notifications and preserves order through edits', () => {
	const initialEntities = [...world.entities];
	const left = doc.createElement('Group');
	const right = doc.createElement('Group');
	const a = doc.createElement('Rect');
	const b = doc.createElement('Rect');
	const c = doc.createElement('Rect');
	const d = doc.createElement('Rect');
	const placeholder = doc.createTextNode('');
	doc.insertNode(doc.stage, left);
	doc.insertNode(doc.stage, right);
	const changes: [Entity, number | undefined][] = [];
	const unsubscribe = world.onChange(ItemIndex, (entity) => {
		changes.push([entity, entity.get(ItemIndex)?.value]);
	});

	doc.insertNode(left, a);
	doc.insertNode(left, placeholder);
	doc.insertNode(left, b);
	expectChildren(left, a, placeholder, b);
	expect(placeholder.entity.has(ItemIndex)).toBe(false);
	expect(changes.splice(0)).toEqual([[a.entity, 0], [b.entity, 1]]);

	doc.insertNode(left, c, b);
	expectChildren(left, a, placeholder, c, b);
	expect(changes.splice(0)).toEqual([[c.entity, 1], [b.entity, 2]]);

	doc.insertNode(left, b, a);
	expectChildren(left, b, a, placeholder, c);
	expect(changes.splice(0)).toEqual([[b.entity, 0], [a.entity, 1], [c.entity, 2]]);

	doc.insertNode(right, b);
	expectChildren(left, a, placeholder, c);
	expectChildren(right, b);
	expect(changes.splice(0)).toEqual([]);

	doc.removeNode(left, a);
	expect(a.entity.isAlive()).toBe(false);
	expectChildren(left, placeholder, c);
	c.entity.set(ItemIndex, { value: 99 });
	changes.length = 0;

	doc.insertNode(left, d);
	expectChildren(left, placeholder, c, d);
	expect(changes.splice(0)).toEqual([[c.entity, 0], [d.entity, 1]]);

	unsubscribe();
	doc.dispose();
	expect(world.entities).toEqual(initialEntities);
	expect(() => getRuntimeDocument(world)).toThrow('no runtime document');
});

it('ignores late property updates from a destroyed subtree and updates live nodes', () => {
	const discarded = doc.createElement('Group');
	const dead = doc.createElement('Rect');
	const live = doc.createElement('Rect');
	doc.insertNode(doc.stage, discarded);
	doc.insertNode(discarded, dead);
	doc.insertNode(doc.stage, live);
	doc.setProperty(dead, 'x', 10);
	doc.setProperty(live, 'x', 20);

	discarded.entity.destroy();
	expect(dead.entity.isAlive()).toBe(false);
	expect(() => doc.setProperty(dead, 'x', 11)).not.toThrow();
	expect(dead.props.x).toBe(10);

	doc.setProperty(live, 'x', 21);
	expect(live.props.x).toBe(21);
	expect(live.entity.get(Position)?.x).toBe(21);
});

it('releases retired subtree hosts after observers run and preserves recycled slots', () => {
	const group = doc.createElement('Group');
	const child = doc.createElement('Rect');
	doc.insertNode(doc.stage, group);
	doc.insertNode(group, child);
	const hosts = store(world, Host);
	const removed: (SceneNode | null | undefined)[] = [];
	world.onRemove(Host, (entity) => removed.push(entity.get(Host)));
	expect(hosts.filter(Boolean)).toHaveLength(3);

	doc.removeNode(doc.stage, group);
	expect(removed).toEqual([child, group]);
	expect(hosts.filter(Boolean)).toHaveLength(1);
	expect(group.entity.isAlive()).toBe(false);
	expect(child.entity.isAlive()).toBe(false);

	const stale = doc.createElement('Rect');
	doc.insertNode(doc.stage, stale);
	stale.entity.destroy();
	const current = doc.createElement('Rect');
	doc.insertNode(doc.stage, current);
	expect(current.entity.id()).toBe(stale.entity.id());
	doc.removeNode(doc.stage, stale);
	expect(current.entity.get(Host)).toBe(current);
	expect(doc.stage.children).toEqual([current]);
});

it('releases disposed hosts and leaves excluded entities and the next mount intact', () => {
	const excluded = doc.node(world.spawn(IsExcluded));
	const group = doc.createElement('Group');
	const child = doc.createElement('Rect');
	const sibling = doc.createElement('Rect');
	const previouslyDestroyed = doc.createElement('Rect');
	doc.insertNode(doc.stage, group);
	doc.insertNode(group, child);
	doc.insertNode(doc.stage, sibling);
	previouslyDestroyed.entity.destroy();
	const dispose = vi.fn();
	child.entity.add(VideoDecoderHandle);
	child.entity.set(VideoDecoderHandle, { dispose: () => dispose() } as VideoDecoderInstance);
	const hosts = store(world, Host);
	// The destroyed one is gone already: the stage, the excluded node and three elements are left.
	expect(hosts.filter(Boolean)).toHaveLength(5);

	doc.dispose();
	expect(dispose).toHaveBeenCalledTimes(1);
	expect(hosts.filter(Boolean)).toEqual([excluded]);
	expect(excluded.entity.get(Host)).toBe(excluded);
	expect(doc.stage.entity.isAlive()).toBe(true);
	expect([group, child, sibling].every(({ entity }) => !entity.isAlive())).toBe(true);

	const next = createRuntimeDocument(world);
	const current = next.createElement('Rect');
	next.insertNode(next.stage, current);
	doc.dispose();
	expect(getRuntimeDocument(world)).toBe(next);
	expect(next.stage.entity.get(Host)).toBe(next.stage);
	expect(current.entity.get(Host)).toBe(current);
});

it('reconciles ticker-driven children after a scene is discarded', () => {
	const discarded = doc.createElement('Scene');
	const live = doc.createElement('Scene');
	doc.insertNode(doc.stage, discarded);
	doc.insertNode(doc.stage, live);
	const promoted = doc.createElement('Rect');
	doc.insertNode(discarded, promoted);
	// A node selected for capture is moved to the stage through ECS before pruning.
	removeChild(world, promoted.entity, discarded.entity);
	discarded.entity.destroy();

	const remaining = world.entities.length;
	let discardedChild: SceneNode | undefined;
	let liveChild: SceneNode | undefined;
	for (const frame of [0, 12, 24, 36, 48]) {
		live.entity.set(Computed, { localTime: frame });
		doc.advanceTicker();
		const visible = withDocument(doc, () => useTicker().frame() % 24 === 12);
		if (visible) {
			discardedChild = doc.createElement('Group');
			const nested = doc.createElement('Rect');
			doc.insertNode(discardedChild, nested);
			doc.insertNode(discardedChild, doc.createTextNode(''));
			doc.insertNode(discarded, discardedChild, promoted);
			expect(doc.getFirstChild(discarded)).toBe(discardedChild);
			expect(doc.getNextSibling(discardedChild)).toBe(promoted);
			expect(doc.getParentNode(nested)).toBe(discardedChild);
			expect(nested.entity.isAlive()).toBe(false);

			liveChild = doc.createElement('Rect');
			doc.insertNode(live, liveChild);
			expectChildren(live, liveChild);
		} else {
			if (discardedChild) doc.removeNode(discarded, discardedChild);
			if (liveChild) doc.removeNode(live, liveChild);
			expect(doc.getFirstChild(discarded)).toBe(promoted);
			expectChildren(live);
		}
		expect(discarded.entity.isAlive()).toBe(false);
		expect(world.entities.length).toBe(remaining + Number(visible));
	}

	doc.insertNode(discarded, live);
	doc.removeNode(discarded, live);
	doc.removeNode(doc.stage, discarded);
	expect(doc.stage.children).toEqual([live]);
	expect(promoted.entity.isAlive()).toBe(true);
	expect(getParentEntity(promoted.entity)).toBe(doc.stage.entity);
	expect(promoted.entity.get(Host)).toBe(promoted);
});

it('inserts a ticker-driven stage child beside a discarded scene at frame 12', () => {
	const { stage } = doc;
	const discarded = doc.createElement('Scene');
	const live = doc.createElement('Scene');
	doc.insertNode(stage, discarded);
	doc.insertNode(stage, live);
	discarded.entity.destroy();

	const changes: [Entity, number | undefined][] = [];
	world.onChange(ItemIndex, (entity) => changes.push([entity, entity.get(ItemIndex)?.value]));
	live.entity.set(Computed, { localTime: 12 });
	doc.advanceTicker();
	expect(withDocument(doc, () => useTicker().frame())).toBe(12);

	const inserted = doc.createElement('Group');
	doc.insertNode(stage, inserted, live);

	expect(stage.children).toEqual([discarded, inserted, live]);
	expect(discarded.entity.isAlive()).toBe(false);
	expect(changes).toEqual([[inserted.entity, 1], [live.entity, 2]]);
	expect(getEntityChildren(world, stage.entity)).toEqual([inserted.entity, live.entity]);
});

it('ends a trimmed clip on the frame the next one starts, at another frame rate', () => {
	world.set(FrameRate, { value: 25 });
	const clip = doc.createElement('Video');
	const next = doc.createElement('Video');
	// Back to back on the 30 fps canvas: 0 - 0.033333 + 1.133333 = 1.1.
	doc.setProperty(clip, 'sourceIn', 0.033333);
	doc.setProperty(clip, 'sourceOut', 1.133333);
	doc.setProperty(next, 'start', 1.1);

	const end = (clip.entity.get(Delay)?.value ?? 0) + clip.entity.get(Trim)!.end!;
	expect(end).toBe(next.entity.get(Delay)!.value);
});

it('keeps cuts and ticker frames on the output\'s frames with motion blur', () => {
	// 30 fps, 8 samples in a half-open shutter.
	world.add(MotionBlur({ samples: 8, stride: 16 }));
	world.set(FrameRate, { value: 30 * 16 });
	const scene = doc.createElement('Scene');
	doc.insertNode(doc.stage, scene);
	const clip = doc.createElement('Rect');
	doc.setProperty(clip, 'start', 1.01);
	expect(clip.entity.get(Delay)?.value).toBe(30 * 16);

	scene.entity.set(Computed, { localTime: 12 * 16 + 7 });
	doc.advanceTicker();
	expect(withDocument(doc, () => useTicker().frame())).toBe(12);
});

it('keeps the editor ticking past a frame whose project code throws, and fails an export there', () => {
	const scene = doc.createElement('Scene');
	doc.insertNode(doc.stage, scene);
	world.get(Tickers)!.add(() => doc.advanceTicker());
	const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
	const drawn: number[] = [];
	const goTo = (localTime: number) => {
		scene.entity.set(Computed, { localTime });
		playbackSystem(world);
	};
	const dispose = createRoot((dispose) => {
		withDocument(doc, () => {
			const { frame } = useTicker();
			createEffect(() => {
				if (frame() === 2 || frame() === 3) throw new ReferenceError('hand is not defined');
				drawn.push(frame());
			});
		});
		return dispose;
	});

	try {
		for (const frame of [1, 2, 3, 4]) goTo(frame);
		expect(drawn).toEqual([0, 1, 4]);
		expect(logged).toHaveBeenCalledOnce();

		world.set(Mode, { value: 'offline-video' });
		expect(() => goTo(2)).toThrow('hand is not defined');
	} finally {
		dispose();
		logged.mockRestore();
	}
});

it('appends a large sibling list without revisiting indexed children', () => {
	const parent = doc.createElement('Group');
	doc.insertNode(doc.stage, parent);
	const first = doc.createElement('Rect');
	doc.insertNode(parent, first);
	const read = vi.fn(() => true);
	Object.defineProperty(first, 'native', { configurable: true, get: read });
	const children = [first];
	batchMountChildren(world, () => {
		for (let i = 1; i <= 1000; i++) {
			const child = doc.createElement('Rect');
			if (i === 1000) child.entity.add(Delay({ value: 600 }));
			doc.insertNode(parent, child);
			children.push(child);
			expect(child.entity.get(ItemIndex)?.value).toBe(i);
		}
	});
	expect(read).not.toHaveBeenCalled();
	Object.defineProperty(first, 'native', { value: true });
	expectChildren(parent, ...children);
	expect(parent.entity.get(Computed)?.end).toBe(children[1000].entity.get(Computed)?.end);
	const next = doc.createElement('Rect');
	doc.insertNode(parent, next, first);
	expectChildren(parent, next, ...children);
});
