/* tslint:disable */
/* eslint-disable */

export function abi_version(): number;

export function bounds_batch(input: Float64Array): Float64Array;

export function compose_batch(input: Float64Array): Float64Array;

export function reduce_peak_bytes(samples: Float32Array, channels: number, frame_offset: number, frames_per_peak: number): Uint8Array;

export function reduce_peaks(samples: Float32Array, channels: number, frame_offset: number, frames_per_peak: number): Float64Array;

export function scan_silence(peaks: Uint8ClampedArray, threshold: number, min_peaks: number): Uint32Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly abi_version: () => number;
    readonly bounds_batch: (a: number, b: number) => [number, number, number, number];
    readonly compose_batch: (a: number, b: number) => [number, number, number, number];
    readonly reduce_peak_bytes: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly reduce_peaks: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly scan_silence: (a: number, b: number, c: number, d: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
