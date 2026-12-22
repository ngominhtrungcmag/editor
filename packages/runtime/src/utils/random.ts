/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** A stable seed accepted by the deterministic random helpers. */
export type RandomSeed = number | string;

/**
 * Converts a numeric or textual seed into a uint32 value.
 *
 * This is intended for repeatable composition output, not cryptography.
 */
export function hashSeed(seed: RandomSeed): number {
	if (typeof seed === 'number' && Number.isFinite(seed)) {
		return Math.floor(seed) >>> 0;
	}

	const text = String(seed);
	let hash = 2166136261;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

/**
 * Mulberry32-based random source whose sequence is stable across preview,
 * capture, and export. It deliberately exposes no wall-clock state.
 */
export class SeededRandom {
	private state: number;
	private readonly rootSeed: number;

	public constructor(seed: RandomSeed = 0) {
		this.rootSeed = hashSeed(seed);
		this.state = this.rootSeed;
	}

	/** Returns the next value in the half-open range [0, 1). */
	public next(): number {
		this.state = (this.state + 0x6d2b79f5) | 0;
		let value = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	}

	/** Returns a floating-point value in [min, max). */
	public nextFloat(min = 0, max = 1): number {
		if (!(max >= min)) throw new Error('Random max must be greater than or equal to min.');
		return min + (max - min) * this.next();
	}

	/** Returns an integer in [min, maxExclusive). */
	public nextInt(min = 0, maxExclusive = 2 ** 32): number {
		if (!Number.isInteger(min) || !Number.isInteger(maxExclusive) || maxExclusive <= min) {
			throw new Error('Random integer range must contain at least one integer.');
		}
		return min + Math.floor(this.next() * (maxExclusive - min));
	}

	/** Returns a deterministic item, or undefined for an empty collection. */
	public pick<T>(items: readonly T[]): T | undefined {
		return items.length === 0 ? undefined : items[this.nextInt(0, items.length)];
	}

	/** Creates a reproducible independent stream derived from this seed. */
	public fork(salt: RandomSeed): SeededRandom {
		return new SeededRandom(`${this.rootSeed}:${String(salt)}`);
	}

	/** Returns the original normalized seed. */
	public seed(): number {
		return this.rootSeed;
	}
}

/** Convenience factory for authoring code that prefers a function call. */
export function createSeededRandom(seed: RandomSeed = 0): SeededRandom {
	return new SeededRandom(seed);
}
