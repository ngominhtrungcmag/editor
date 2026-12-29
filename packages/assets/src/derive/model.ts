/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
	Box3, DirectionalLight, HemisphereLight, Line, LoadingManager, Mesh, PerspectiveCamera, Points,
	PMREMGenerator, Scene, SkinnedMesh, Sphere, Texture, WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

import { probeGlb } from '../glb';

/** A single view, redrawn only on demand. The caller owns the canvas and releases the view. */
export async function openModel(file: Blob, canvas: HTMLCanvasElement) {
	// A linked file may have changed since import. Never fetch dependencies from a model.
	await probeGlb(file);
	const manager = new LoadingManager().setURLModifier(url => {
		if (!/^(blob:|data:)/i.test(url)) throw new Error('External GLB resources are not supported');
		return url;
	});
	const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
	const gltf = await loader.parseAsync(await file.arrayBuffer(), '');
	const scene = new Scene();
	scene.add(gltf.scene);
	let renderer: WebGLRenderer | undefined;
	let environment: ReturnType<PMREMGenerator['fromScene']> | undefined;
	function dispose() {
		for (const root of gltf.scenes) root.traverse(node => {
			if (!(node instanceof Mesh || node instanceof Line || node instanceof Points)) return;
			if (node instanceof SkinnedMesh) node.skeleton.dispose();
			node.geometry.dispose();
			for (const material of [node.material].flat()) {
				for (const value of Object.values(material)) {
					if (!(value instanceof Texture)) continue;
					value.dispose();
					if (value.image instanceof ImageBitmap) value.image.close();
				}
				material.dispose();
			}
		});
		environment?.dispose();
		renderer?.dispose();
		renderer?.forceContextLoss();
	}
	try {
		const { center, radius } = new Box3().setFromObject(gltf.scene).getBoundingSphere(new Sphere());
		if (!Number.isFinite(radius) || radius <= 0) throw new Error('Empty GLB scene');
		const camera = new PerspectiveCamera(35, 1, radius * 0.01, radius * 10);
		const light = new DirectionalLight(0xfff4e5, 2);
		light.position.set(3, 5, 4);
		scene.add(light, new HemisphereLight(0xe5efff, 0x70645c, 1.1));
		renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
		const generator = new PMREMGenerator(renderer);
		const room = new RoomEnvironment();
		try {
			environment = generator.fromScene(room, 0.04);
			scene.environment = environment.texture;
		} finally {
			room.dispose();
			generator.dispose();
		}

		let azimuth: number;
		let elevation: number;
		const draw = () => {
			camera.position.setFromSphericalCoords(radius * 3.8, Math.PI / 2 - elevation, azimuth).add(center);
			camera.lookAt(center);
			renderer!.render(scene, camera);
		};
		const reset = () => {
			azimuth = 0.35;
			elevation = 0.22;
			draw();
		};
		const orbit = (dx: number, dy: number) => {
			azimuth -= dx * 0.01;
			elevation = Math.max(-1.55, Math.min(1.55, elevation + dy * 0.01));
			draw();
		};
		reset();
		return { orbit, reset, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}
