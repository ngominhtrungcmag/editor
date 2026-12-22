/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { AnimationType } from '../constants';
import { Animation, AudioBusHandle, Cache, ChildOf, Computed, Culled, Geometry, Keyframe, KeyframeTrack, Playback, Position, Root, Tickers, Time } from '../traits';
import { createRuntimeWorld } from '../world/create-world';
import { motionSystem } from './motion';
import { playbackSystem } from './playback';

it('samples fractional keyframes and exact endpoints in either direction, skipping zero-duration presets', () => {
	const world = createRuntimeWorld('motion-keyframes');
	try {
		const shape = world.spawn(Computed, Cache, Geometry, Position({ x: 100 }));
		const track = world.spawn(Cache, KeyframeTrack({ property: 'position.x' }), ChildOf(shape));
		for (const [time, value] of [[4.5, 40], [0.5, 8], [2.5, 24]]) {
			world.spawn(Keyframe({ time, value }), ChildOf(track));
		}
		world.spawn(Animation({ duration: 0 }), ChildOf(shape));
		const samples = [[0, 8], [0.5, 8], [1.25, 14], [2.5, 24], [3.75, 34], [4.5, 40], [5, 40]];
		for (const [localTime, positionX] of [...samples, ...samples.toReversed()]) {
			shape.set(Computed, { localTime });
			motionSystem(world);
			expect(shape.get(Computed)).toMatchObject({ positionX, opacity: 1 });
		}

		track.destroy();
		shape.set(Position, { x: 123.5 });
		motionSystem(world);
		expect(shape.get(Computed)?.positionX).toBe(123.5);
	} finally {
		world.destroy();
	}
});

it('keeps fading the volume of an audible clip while it is off-canvas', () => {
	const world = createRuntimeWorld('motion-culled-gain');
	try {
		const clip = world.spawn(Computed({ start: 0, end: 90 }), Cache, Geometry, AudioBusHandle);
		world.spawn(Animation({ type: AnimationType.GAIN, duration: 10 }), ChildOf(clip));
		motionSystem(world);
		expect(clip.get(Computed)?.volume).toBe(-Infinity);

		clip.add(Culled);
		clip.set(Computed, { localTime: 30 });
		motionSystem(world);
		expect(clip.get(Computed)?.volume).toBe(0);
	} finally {
		world.destroy();
	}
});

it('runs custom ticker code at fractional forward and reverse loop boundaries', () => {
	const world = createRuntimeWorld('motion-loop');
	try {
		const scene = world.spawn(Playback({ playing: true, loop: true, speed: 0.5 }), Computed({ duration: 30 }));
		const shape = world.spawn(Computed, Cache, Geometry, Position, ChildOf(world.get(Root)!));
		const clock = () => scene.get(Computed)!.localTimeInSeconds;
		world.get(Tickers)!.add(() => shape.set(Position, { x: clock() ** 2 * 64 }));

		scene.set(Computed, { localTimeInSeconds: 0.75 });
		world.set(Time, { delta: 250 });
		playbackSystem(world);
		expect(clock()).toBe(0.875);
		expect(shape.get(Computed)?.positionX).toBe(49);
		playbackSystem(world);
		expect(clock()).toBe(0);
		expect(shape.get(Computed)?.positionX).toBe(0);

		scene.set(Playback, { speed: -0.5 });
		playbackSystem(world);
		expect(clock()).toBe(1);
		expect(shape.get(Computed)?.positionX).toBe(64);
		playbackSystem(world);
		expect(clock()).toBe(0.875);
		expect(shape.get(Computed)?.positionX).toBe(49);
	} finally {
		world.destroy();
	}
});
