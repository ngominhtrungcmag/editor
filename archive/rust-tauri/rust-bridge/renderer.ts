/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. */

export type RendererBindings = {
	abi_version(): number;
	tessellate(input: Float64Array): Float32Array;
};

type State = 'disabled' | 'initializing' | 'active' | 'fallback' | 'unsupported';

/** Rust owns scene validation and tessellation. The host owns WebGPU submission. */
export function createRendererBackend() {
	let api: RendererBindings | undefined;
	let state: State = 'disabled';
	let reason = 'off';
	let build = 'none';
	let fallbacks = 0;

	function fail(code: string) {
		api = undefined;
		state = 'fallback';
		reason = code;
		fallbacks++;
	}

	return {
		diagnostics: () => ({
			state,
			backend: api ? 'rust-wasm' : 'typescript',
			reason,
			build,
			fallbacks,
		}),
		 tessellate(input: Float64Array): Float32Array | undefined {
			if (!(input instanceof Float64Array)) throw new TypeError('renderer ABI 1 input');
			if (!api) return undefined;
			try {
				const output = api.tessellate(input);
				if (output instanceof Float32Array) return output;
				fail('shape');
			} catch {
				fail('trap');
			}
			return undefined;
		},
		async init(
			enabled: boolean,
			load: () => Promise<{ api: RendererBindings; build: string }>,
		) {
			if (!enabled || state !== 'disabled') return;
			if (typeof WebAssembly === 'undefined') {
				state = 'unsupported';
				reason = 'unsupported';
				return;
			}
			state = 'initializing';
			reason = 'loading';
			try {
				const module = await load();
				build = module.build;
				if (module.api.abi_version() !== 1 || typeof module.api.tessellate !== 'function') {
					fail('abi');
					return;
				}
				api = module.api;
				state = 'active';
				reason = 'ready';
			} catch {
				fail('load');
			}
		},
	};
}
