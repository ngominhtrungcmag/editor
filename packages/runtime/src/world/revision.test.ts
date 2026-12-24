/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, expect, it } from 'vitest';

import { motionSystem } from '../systems/motion';
import { playbackSystem } from '../systems/playback';
import { transformSystem } from '../systems/transform';
import {
	Camera, ChildOf, Computed, Culled, Delay, Dragging, Flip, Geometry, Group, Hidden, LocalTransform, Pivot, Position,
	RenderSurface, Root, Rotation, Scene, Size, Trim, WorldBounds, WorldTransform,
} from '../traits';
import { createRuntimeWorld } from './create-world';
import { store } from './store';

import type { Entity } from 'koota';
import type { RuntimeWorld } from './create-world';

const derived = [Computed, LocalTransform, WorldTransform, WorldBounds] as const;

let world: RuntimeWorld;
let scene: Entity;
let group: Entity;
let shape: Entity;

function run(reuse: boolean) {
	playbackSystem(world, { reuse });
	motionSystem(world);
	transformSystem(world, { reuse });
}

/** Everything the two walks write, for every node. */
const state = () => structuredClone([scene, group, shape, ...world.query(Geometry)].filter((entity) => entity.isAlive())
	.map((entity) => [entity.has(Culled), ...derived.map((trait) => entity.get(trait as typeof Computed))]));

beforeEach(() => {
	world = createRuntimeWorld('reuse');
	const root = world.get(Root)!;
	scene = world.spawn(...derived, Geometry, Scene, ChildOf(root), Size({ width: 1280, height: 720 }), Trim({ start: 0, end: 100 }));
	group = world.spawn(...derived, Group, ChildOf(scene), Position({ x: 10, y: 20 }));
	shape = world.spawn(...derived, Geometry, ChildOf(group), Size({ width: 40, height: 30 }), Trim({ start: 0, end: 50 }));
	// Adding and culling settle over the first passes.
	for (let i = 0; i < 3; i++) run(false);
});
afterEach(() => world.destroy());

it('keeps the last walk while nothing has changed', () => {
	store(world, WorldTransform).e[shape.id()] = 12345;
	store(world, Computed).visibility[shape.id()] = 0.5;
	run(true);
	expect(shape.get(WorldTransform)!.e).toBe(12345);
	expect(shape.get(Computed)!.visibility).toBe(0.5);

	run(false);
	expect(shape.get(WorldTransform)!.e).not.toBe(12345);
	expect(shape.get(Computed)!.visibility).toBe(1);
});

it.each<[string, () => void]>([
	['a moved node', () => group.set(Position, { x: 300, y: 5 })],
	['a trait added', () => shape.add(Rotation({ value: 45 }))],
	['a trait removed', () => group.remove(Position)],
	['a resize', () => shape.set(Size, { width: 400, height: 300 })],
	['a flip about a pivot', () => shape.add(Flip({ x: -1, y: 1 }), Pivot({ x: 7, y: 0 }))],
	['a hidden node', () => shape.add(Hidden)],
	['a shorter clip', () => shape.set(Trim, { start: 0, end: 0 })],
	['a delayed clip', () => shape.add(Delay({ value: 30 }))],
	['a drag', () => { shape.add(Delay({ value: 30 })); run(true); shape.add(Dragging); }],
	['a new node', () => void world.spawn(...derived, Geometry, ChildOf(group), Size({ width: 900, height: 9 }))],
	['a deleted node', () => shape.destroy()],
	['a new parent', () => shape.add(ChildOf(scene))],
	['the playhead', () => { store(world, Computed).localTime[scene.id()] = 80; }],
	['the camera', () => world.get(Root)!.set(Camera, { a: 2, b: 0, c: 0, d: 2, e: 9, f: 9 })],
	['the display scale', () => world.set(RenderSurface, { resolution: 2 })],
	['the size of the stage', () => world.set(RenderSurface, { canvas: { width: 4, height: 4 } as HTMLCanvasElement })],
])('walks again after %s', (_, change) => {
	const before = state();
	change();
	// Twice: a cull found by one pass is played out by the next.
	run(true);
	run(true);
	const reused = state();
	run(false);
	run(false);
	expect(reused).toEqual(state());
	expect(reused).not.toEqual(before);
});
