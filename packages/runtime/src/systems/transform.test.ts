/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { identity2D, multiply2D, rotate2D, scale2D, skew2D, translate2D } from '../math/matrix2d';
import {
	Cache, Camera, ChildOf, ClipPath, Computed, Geometry, Group, HitRegions, Interactive, ItemIndex,
	LocalTransform, Pivot, Position, RenderSurface, Root, Rotation, Scale, Size, Skew, WorldBounds, WorldTransform,
} from '../traits';
import { childrenOf } from '../world/children';
import { createRuntimeWorld } from '../world/create-world';
import { playbackSystem } from './playback';
import { transformSystem } from './transform';

import type { Entity } from 'koota';
import type { Mat2D } from '../math/matrix2d';

const columns = ['a', 'b', 'c', 'd', 'e', 'f'] as const;
const row = (matrix: Mat2D) => columns.map((key) => matrix[key]);

it('matches a parent-first data-only hierarchy against ECS placement and render checkpoints', async () => {
	const world = createRuntimeWorld('hierarchy-oracle');
	const addPath = vi.fn();
	const clip = vi.fn();
	const noop = () => {};
	vi.stubGlobal('Path2D', class { rect = noop; closePath = noop; addPath = addPath; });
	vi.stubGlobal('DOMMatrix', class { constructor(public values: number[] = []) {} });
	try {
		const { renderSystem } = await import('./render');
		const root = world.get(Root)!;
		const derived = [Computed, Cache, LocalTransform, WorldTransform, WorldBounds] as const;
		root.set(Camera, identity2D());
		const ctx = {
			save: noop, restore: noop, transform: noop, setTransform: noop,
			clearRect: noop, fillRect: noop, beginPath: noop, rect: noop, closePath: noop,
			getTransform: identity2D, setLineDash: noop, clip, globalAlpha: 1,
		};
		world.set(RenderSurface, {
			canvas: { width: 800, height: 600 } as HTMLCanvasElement,
			ctx: ctx as unknown as CanvasRenderingContext2D,
			resolution: 2,
		});
		const group = world.spawn(...derived, Group, Interactive, ChildOf(root), Position({ x: 40, y: 50 }), Rotation({ value: 30 }));
		const shape = world.spawn(...derived, Geometry, Interactive, ChildOf(group), ItemIndex({ value: 1 }),
			Size({ width: 10, height: 8 }), Pivot, Position({ x: 12, y: 8 }), Skew({ x: 25, y: -15 }), Scale({ x: -1, y: 2 }));
		const late = world.spawn(...derived, Geometry, Interactive, ChildOf(group), ItemIndex({ value: 0 }),
			Position({ x: 20, y: 10 }), Size({ width: 5, height: 7 }), Pivot, Scale({ x: 0 }));
		const path = world.spawn(...derived, ClipPath, ChildOf(shape));
		const cutter = world.spawn(...derived, Geometry, ChildOf(path), Size({ width: 6, height: 4 }), Pivot, Position({ x: 2, y: 3 }));
		const inputs = [
			{ id: group.id(), parent: null, local: multiply2D(translate2D(40, 50), rotate2D(30)), visible: 1 },
			{ id: shape.id(), parent: group.id(), local: [translate2D(12, 8), skew2D(25, -15), scale2D(-1, 2)].reduce(multiply2D), visible: 1 },
			{ id: path.id(), parent: shape.id(), local: identity2D(), visible: 1 },
			{ id: cutter.id(), parent: path.id(), local: translate2D(2, 3), visible: 1 },
			{ id: late.id(), parent: group.id(), local: multiply2D(translate2D(20, 10), scale2D(0, 1)), visible: 0 },
		];
		const expectedWorld = new Map<number, Mat2D>();
		const place = ({ id, parent, local }: typeof inputs[number]) => {
			const matrix = multiply2D(parent === null ? scale2D(2, 2) : expectedWorld.get(parent)!, local);
			expectedWorld.set(id, matrix);
			return { id, matrix: row(matrix) };
		};

		for (const entity of [shape, cutter]) entity.set(Computed, { start: 0, end: 1 });
		late.set(Computed, { start: 1, end: 2 });
		playbackSystem(world);
		transformSystem(world);
		renderSystem(world);

		// Match the release renderer's plain-data snapshot of IDs, matrices,
		// visibility and hits, while retaining parent IDs for comparison.
		function extract(parent: Entity): typeof inputs {
			return childrenOf(world, parent).flatMap((entity) => [{
				id: entity.id(), parent: parent === root ? null : parent.id(),
				local: entity.get(LocalTransform)!,
				visible: entity.get(Computed)!.visibility,
			}, ...extract(entity)]);
		}
		const extracted = structuredClone(extract(root));
		expect(extracted).toEqual(inputs);
		const expected = extracted.map(place);
		const matrices = [group, shape, path, cutter, late].map((entity) => ({
			id: entity.id(), matrix: row(entity.get(WorldTransform)!),
		}));
		expect(matrices).toEqual(expected);
		const hits = world.get(HitRegions)!.list;
		const entityHits = () => hits.flatMap(({ target }) =>
			target.kind === 'entity' ? [target.id.id()] : []);
		expect(entityHits()).toEqual([group.id(), shape.id()]);
		expect(clip).toHaveBeenCalledTimes(1);
		expect(addPath).toHaveBeenCalledExactlyOnceWith(expect.anything(), { values: row(expectedWorld.get(cutter.id())!) });
		hits.length = 0;
		clip.mockClear();
		late.set(Computed, { start: 0 });
		cutter.set(Computed, { start: 1 });
		playbackSystem(world);
		transformSystem(world);
		renderSystem(world);
		expect(entityHits()).toEqual([group.id(), late.id(), shape.id()]);
		expect(clip).not.toHaveBeenCalled();
	} finally {
		world.destroy();
		vi.unstubAllGlobals();
	}
});
