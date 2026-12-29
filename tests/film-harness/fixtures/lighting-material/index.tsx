// SPDX-License-Identifier: MPL-2.0
import { createEffect, onCleanup, onMount } from "solid-js";
import { useTicker, type SceneNode } from "@orbital/jsx";
import * as THREE from "three";

export default function Glaze() {
  const { frame } = useTicker();
  let surface: SceneNode | undefined;
  onMount(() => {
    const canvas = surface!.element!;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(canvas.width, canvas.height, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(39, 16 / 9, 0.1, 30);
    camera.position.z = 6;
    const glaze = new THREE.MeshStandardMaterial({ color: 0xe57828, roughness: 0.27, metalness: 0.15 });
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(1.55, 64, 48), glaze);
    sphere.name = "amber";
    const key = new THREE.DirectionalLight(0xfff4de, 3.6);
    key.position.set(-5, 3, 4);
    scene.add(sphere, key, new THREE.AmbientLight(0xfff7ee, 0.25));
    // Register surface, scene and camera here for the production inspector.
    createEffect(() => {
      sphere.rotation.y = frame() / 120;
      renderer.render(scene, camera);
    });
    onCleanup(() => {
      sphere.geometry.dispose();
      glaze.dispose();
      renderer.dispose();
    });
  });
  return (
    <stage id="stage1">
      <scene id="glaze" active width={1280} height={720} workarea={[0, 4]} fill="#203148">
        <surface id="studio" ref={surface} width={1280} height={720} />
      </scene>
    </stage>
  );
}
