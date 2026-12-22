import { createSeededRandom, hashSeed, SeededRandom } from './random';
import { describe, expect, it } from 'vitest';

describe('SeededRandom', () => {
	it('replays the same sequence for the same numeric and textual seed', () => {
		expect(hashSeed('orbital')).toBe(hashSeed('orbital'));
		const first = new SeededRandom('orbital');
		const second = new SeededRandom('orbital');
		expect(Array.from({ length: 8 }, () => first.next())).toEqual(Array.from({ length: 8 }, () => second.next()));
		expect(createSeededRandom('orbital').seed()).toBe(hashSeed('orbital'));
	});

	it('keeps values inside the requested ranges and picks deterministically', () => {
		const random = new SeededRandom(42);
		for (let index = 0; index < 20; index++) {
			expect(random.nextFloat(-2, 3)).toBeGreaterThanOrEqual(-2);
			expect(random.nextFloat(-2, 3)).toBeLessThan(3);
			expect(random.nextInt(4, 9)).toBeGreaterThanOrEqual(4);
			expect(random.nextInt(4, 9)).toBeLessThan(9);
		}
		expect(new SeededRandom(42).pick(['a', 'b', 'c'])).toBe(new SeededRandom(42).pick(['a', 'b', 'c']));
		expect(new SeededRandom(42).pick([])).toBeUndefined();
	});

	it('creates independent reproducible forks', () => {
		const a = new SeededRandom('project').fork('scene-a');
		const b = new SeededRandom('project').fork('scene-a');
		expect(a.next()).toBe(b.next());
		expect(new SeededRandom('project').fork('scene-a').next()).not.toBe(new SeededRandom('project').fork('scene-b').next());
	});

	it('handles boundary ranges and normalizes non-finite numeric seeds', () => {
		const random = new SeededRandom(7);
		expect(random.nextFloat(3, 3)).toBe(3);
		expect(() => random.nextFloat(4, 3)).toThrow(/greater than or equal/);
		expect(() => random.nextInt(2, 2)).toThrow(/at least one integer/);
		expect(() => random.nextInt(0, 1.5)).toThrow(/at least one integer/);
		expect(new SeededRandom(Number.NaN).seed()).toBe(hashSeed('NaN'));
		expect(new SeededRandom(Number.POSITIVE_INFINITY).seed()).toBe(hashSeed('Infinity'));
	});

	it('keeps next values in the half-open interval at extreme seeds', () => {
		for (const seed of [0, 1, -1, 2 ** 32, '']) {
			const value = new SeededRandom(seed).next();
			expect(value).toBeGreaterThanOrEqual(0);
			expect(value).toBeLessThan(1);
		}
	});
});
