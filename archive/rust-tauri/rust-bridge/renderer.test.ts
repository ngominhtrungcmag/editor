import { describe, expect, it } from 'vitest';

import { createRendererBackend } from './renderer';

const input = new Float64Array([0, 2, 0, 0, 1, 1, 1, 1, 0, 4, 4]);

describe('Rust renderer bridge', () => {
	it('activates the Rust tessellator and reports diagnostics', async () => {
		const backend = createRendererBackend();
		await backend.init(true, async () => ({
			build: 'test-build',
			api: {
				abi_version: () => 1,
				tessellate: () => new Float32Array([1, 2, 3]),
			},
		}));

		expect(backend.tessellate(input)).toEqual(new Float32Array([1, 2, 3]));
		expect(backend.diagnostics()).toMatchObject({
			state: 'active',
			backend: 'rust-wasm',
			reason: 'ready',
			build: 'test-build',
		});
	});

	it('fails closed after a Rust trap', async () => {
		const backend = createRendererBackend();
		await backend.init(true, async () => ({
			build: 'test-build',
			api: { abi_version: () => 1, tessellate: () => { throw new Error('trap'); } },
		}));

		expect(backend.tessellate(input)).toBeUndefined();
		expect(backend.diagnostics()).toMatchObject({ state: 'fallback', reason: 'trap', fallbacks: 1 });
		expect(backend.tessellate(input)).toBeUndefined();
	});
});
