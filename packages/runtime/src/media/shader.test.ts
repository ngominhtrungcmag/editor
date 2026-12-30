/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, expect, it, vi } from 'vitest';

import type { ShaderHost } from './shader';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

async function setupShaderHost() {
	vi.resetModules();
	const { ShaderHost } = await import('./shader');
	const copy = vi.fn();
	const destroy = vi.fn();
	const createTexture = vi.fn(({ size: [width, height] }) => ({ width, height, createView: vi.fn(), destroy }));
	const destroyBuffer = vi.fn();
	const createBuffer = vi.fn(({ size }: { size: number }) => ({ size, destroy: destroyBuffer }));
	const createRenderPipelineAsync = vi.fn(async (): Promise<GPURenderPipeline> => ({}) as GPURenderPipeline);
	const pushErrorScope = vi.fn();
	const popErrorScope = vi.fn(async (): Promise<GPUError | null> => null);
	const bufferContents = new Map<ReturnType<typeof createBuffer>, number[]>();
	const writeBuffer = vi.fn((buffer: ReturnType<typeof createBuffer>, _offset: number, values: Float32Array) => {
		bufferContents.set(buffer, [...values]);
	});
	const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() };
	const device = {
		createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
		createBindGroupLayout: vi.fn(), createPipelineLayout: vi.fn(), createRenderPipeline: vi.fn(), createRenderPipelineAsync,
		pushErrorScope, popErrorScope, createSampler: vi.fn(), createBuffer, createBindGroup: vi.fn(() => ({})),
		createTexture, createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: vi.fn() }),
		queue: { submit: vi.fn(), writeBuffer, copyExternalImageToTexture: copy },
	};
	vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ requestDevice: async () => device }), getPreferredCanvasFormat: () => 'rgba8unorm' } });
	vi.stubGlobal('GPUShaderStage', { FRAGMENT: 2 });
	vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, COPY_DST: 2 });
	vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
	vi.stubGlobal('OffscreenCanvas', class {
		constructor(public width: number, public height: number) {}
		getContext() { return { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: () => ({ createView: vi.fn() }) }; }
	});
	class Bitmap {}
	vi.stubGlobal('ImageBitmap', Bitmap);
	const drawImage = vi.fn();
	const ctx = { drawImage } as unknown as OffscreenCanvasRenderingContext2D;
	const host = new ShaderHost();
	const draw = (source: GPUCopyExternalImageSource | null = null, revision?: number, uniforms: Parameters<ShaderHost['draw']>[8] = null) =>
		host.draw(ctx, 1, 1, source, 1, 1, [0, 0, 1, 1], 0, uniforms, revision);
	return { host, draw, drawImage, pass, Bitmap, copy, createTexture, destroy, createBuffer, destroyBuffer, bufferContents, createRenderPipelineAsync, pushErrorScope, popErrorScope };
}

it('reuses uploads by bitmap or explicit frame revision and clears a 1×1 source when the media is removed', async () => {
	const { host, draw, Bitmap, copy, createTexture, destroy, destroyBuffer } = await setupShaderHost();

	try {
		host.setCode('shader A');
		await host.whenReady();
		const bitmap = new Bitmap() as ImageBitmap;
		draw(bitmap);
		draw(bitmap);
		expect(copy).toHaveBeenCalledTimes(1);

		host.setCode('shader B');
		await host.whenReady();
		draw(bitmap);
		expect(createTexture).toHaveBeenCalledTimes(1);
		expect(copy).toHaveBeenCalledTimes(1);
		expect(destroyBuffer).toHaveBeenCalledTimes(1);

		const mutable = new OffscreenCanvas(1, 1);
		draw(mutable);
		draw(mutable);
		draw(mutable, 0);
		draw(mutable, 0);
		draw(mutable, 1);
		expect(copy).toHaveBeenCalledTimes(5);
		draw(null);
		draw(null);
		expect(createTexture).toHaveBeenCalledTimes(2);
		expect(destroy).toHaveBeenCalledOnce();
		// The replacement has no upload, so WebGPU initializes it to transparent black.
		expect(copy).toHaveBeenCalledTimes(5);
		draw(mutable, 1);
		expect(copy).toHaveBeenCalledTimes(6);
	} finally {
		host.dispose();
	}
	expect(destroyBuffer).toHaveBeenCalledTimes(2);
});

it('passes the media through as soon as replacement WGSL is requested', async () => {
	const { host, draw, drawImage, destroyBuffer } = await setupShaderHost();
	try {
		host.setCode('original');
		await host.whenReady();
		expect(draw()).toBe(true);

		host.setCode('replacement');
		expect(host.ready).toBe(false);
		expect(draw()).toBe(false);
		expect(drawImage).toHaveBeenCalledOnce();
		expect(destroyBuffer).toHaveBeenCalledOnce();

		await host.whenReady();
		expect(host.ready).toBe(true);
		expect(draw()).toBe(true);
	} finally {
		host.dispose();
	}
});

it('stays in passthrough when a valid module cannot create the render pipeline, then recovers', async () => {
	const { host, draw, createBuffer, createRenderPipelineAsync } = await setupShaderHost();
	const error = new Error('Entry point "main" does not exist');
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		host.setCode('original');
		await host.whenReady();
		createRenderPipelineAsync.mockRejectedValueOnce(error);
		host.setCode('@fragment fn differentName() -> @location(0) vec4f { return vec4f(1.0); }');
		await host.whenReady();

		expect(host.ready).toBe(false);
		expect(draw()).toBe(false);
		expect(createBuffer).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledWith('[shader-paint]', error);

		host.setCode('recovery');
		await host.whenReady();
		expect(draw()).toBe(true);
	} finally {
		host.dispose();
	}
});

it('fails validation from the pipeline layout without installing or allocating buffers', async () => {
	const { host, draw, createBuffer, pushErrorScope, popErrorScope } = await setupShaderHost();
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	popErrorScope.mockResolvedValueOnce({ message: 'Invalid layout' });
	try {
		host.setCode('invalid layout');
		await host.whenReady();
		expect(draw()).toBe(false);
		expect(createBuffer).not.toHaveBeenCalled();
		expect(pushErrorScope).toHaveBeenCalledWith('validation');
		expect(log.mock.calls[0]?.[1]).toMatchObject({ message: 'Invalid layout' });
	} finally {
		host.dispose();
	}
});

it('destroys partially allocated buffers if pipeline setup throws', async () => {
	const { host, draw, createBuffer, destroyBuffer } = await setupShaderHost();
	const error = new Error('Could not allocate globals');
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	createBuffer.mockImplementationOnce(({ size }) => ({ size, destroy: destroyBuffer }));
	createBuffer.mockImplementationOnce(() => { throw error; });
	try {
		host.setCode('@group(1) @binding(0) var<uniform> tint: vec3f;');
		await host.whenReady();
		expect(draw()).toBe(false);
		expect(destroyBuffer).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledWith('[shader-paint]', error);
	} finally {
		host.dispose();
	}
	expect(destroyBuffer).toHaveBeenCalledOnce();
});

it.each(['replaced', 'disposed', 'rejected after replacement'] as const)(
	'does not allocate or install a pipeline when its in-flight request was %s', async (scenario) => {
		const { host, draw, pass, createBuffer, destroyBuffer, createRenderPipelineAsync, popErrorScope } = await setupShaderHost();
		const original = Promise.withResolvers<GPURenderPipeline>();
		const started = Promise.withResolvers<void>();
		const winner = {} as GPURenderPipeline;
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		createRenderPipelineAsync.mockImplementationOnce(() => {
			started.resolve();
			return original.promise;
		});
		try {
			host.setCode('@group(1) @binding(0) var<uniform> tint: vec3f;');
			const pending = host.whenReady();
			await Promise.race([started.promise, pending]);
			expect(createRenderPipelineAsync).toHaveBeenCalledOnce();
			expect(popErrorScope).toHaveBeenCalledOnce();
			expect(createBuffer).not.toHaveBeenCalled();
			if (scenario === 'disposed') {
				host.dispose();
			} else {
				createRenderPipelineAsync.mockResolvedValueOnce(winner);
				host.setCode('winner');
				await host.whenReady();
			}
			if (scenario === 'rejected after replacement') original.reject(new Error('obsolete pipeline'));
			else original.resolve({} as GPURenderPipeline);
			await pending;

			if (scenario === 'disposed') {
				expect(draw()).toBe(false);
				expect(createBuffer).not.toHaveBeenCalled();
			} else {
				expect(draw()).toBe(true);
				expect(pass.setPipeline).toHaveBeenCalledWith(winner);
				expect(createBuffer).toHaveBeenCalledOnce();
			}
			expect(log).not.toHaveBeenCalled();
		} finally {
			original.resolve({} as GPURenderPipeline);
			host.dispose();
		}
		expect(destroyBuffer).toHaveBeenCalledTimes(createBuffer.mock.calls.length);
	},
);

it.each(['tint', 'constructor'])('clears uniform %s when its key is removed or its map is unset', async (name) => {
	const { host, draw, createBuffer, bufferContents } = await setupShaderHost();
	try {
		host.setCode(`@group(1) @binding(0) var<uniform> ${name}: vec3f;`);
		await host.whenReady();
		const buffer = createBuffer.mock.results.map(({ value }) => value).find(({ size }) => size === 12)!;
		draw(null, undefined, { [name]: [1, 0, 0] });
		expect(bufferContents.get(buffer)).toEqual([1, 0, 0]);
		draw(null, undefined, {});
		expect(bufferContents.get(buffer)).toEqual([0, 0, 0]);
		draw(null, undefined, { [name]: [0, 1, 0] });
		expect(bufferContents.get(buffer)).toEqual([0, 1, 0]);
		draw();
		expect(bufferContents.get(buffer)).toEqual([0, 0, 0]);
	} finally {
		host.dispose();
	}
});
