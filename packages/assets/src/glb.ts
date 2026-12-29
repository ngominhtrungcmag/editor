/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const GLB_MIME = 'model/gltf-binary';

/** Inspect the container without decoding textures or reading the binary mesh into memory. */
export async function probeGlb(file: Blob) {
	const header = new DataView(await file.slice(0, 20).arrayBuffer());
	if (header.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2) {
		throw new Error('Expected a binary glTF 2.0 model');
	}
	const length = header.getUint32(12, true);
	const end = 20 + length;
	if (header.getUint32(8, true) !== file.size || header.getUint32(16, true) !== 0x4e4f534a
		|| length % 4 || end > file.size || length > 32 * 1024 * 1024) {
		throw new Error('Invalid GLB length or JSON chunk (maximum 32 MiB)');
	}

	const json = JSON.parse(await file.slice(20, end).text());
	const scene = json?.scene ?? 0;
	if (json?.asset?.version !== '2.0' || !Array.isArray(json.meshes) || !json.meshes.length
		|| !Array.isArray(json.scenes) || !Number.isSafeInteger(scene) || !Array.isArray(json.scenes[scene]?.nodes)
		|| !json.scenes[scene].nodes.length || !Array.isArray(json.nodes) || !json.nodes.length
		|| !Array.isArray(json.buffers) || !json.buffers.length
		|| !Array.isArray(json.images ?? []) || !Array.isArray(json.animations ?? [])) {
		throw new Error('Expected a glTF 2.0 scene with meshes');
	}
	for (const resource of [...json.buffers, ...(json.images ?? [])]) {
		if (!resource || typeof resource !== 'object') throw new Error('Invalid GLB resource');
		if (resource.uri !== undefined && (typeof resource.uri !== 'string' || !/^data:/i.test(resource.uri))) {
			throw new Error('GLB must embed its buffers and textures');
		}
	}
	const buffer = json.buffers[0];
	if (buffer.uri === undefined) {
		const bin = new DataView(await file.slice(end, end + 8).arrayBuffer());
		const size = bin.byteLength === 8 ? bin.getUint32(0, true) : 0;
		if (!size || size % 4 || bin.getUint32(4, true) !== 0x004e4942 || end + 8 + size > file.size
			|| !Number.isSafeInteger(buffer.byteLength) || buffer.byteLength < 1 || size < buffer.byteLength || size - buffer.byteLength > 3) {
			throw new Error('Missing or truncated GLB binary chunk');
		}
	}
	// Models have no intrinsic pixel dimensions. Use a square default for placement and still paints.
	const animations = Array.isArray(json.animations) ? json.animations.length : 0;
	return { type: 'MODEL' as const, width: 1024, height: 1024, meshes: json.meshes.length, animations };
}

/** Keep Three.js out of the initial bundle and avoid a WebGL context per visible library card. */
export async function openModelView(file: Blob, canvas: HTMLCanvasElement) {
	const { openModel } = await import('./derive/model');
	return openModel(file, canvas);
}

let pending = Promise.resolve();

export function renderModelStill(file: Blob, width: number): Promise<ImageBitmap> {
	const result = pending.then(async () => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = width;
		const view = await openModelView(file, canvas);
		try {
			return await createImageBitmap(canvas);
		} finally {
			view.dispose();
		}
	});
	pending = result.then(() => {}, () => {});
	return result;
}
