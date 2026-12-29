/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** A standalone GLB 2.0 triangle, with optional JSON overrides for malformed-file tests. */
export function triangleGlb(overrides: Record<string, unknown> = {}): Blob {
	const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
	const json = JSON.stringify({
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
		buffers: [{ byteLength: vertices.byteLength }],
		bufferViews: [{ buffer: 0, byteLength: vertices.byteLength }],
		accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
		...overrides,
	});
	const chunk = json.padEnd(Math.ceil(json.length / 4) * 4);
	return new Blob([
		new Uint32Array([0x46546c67, 2, 28 + chunk.length + vertices.byteLength, chunk.length, 0x4e4f534a]),
		chunk, new Uint32Array([vertices.byteLength, 0x004e4942]), vertices,
	]);
}
