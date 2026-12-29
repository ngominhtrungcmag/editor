// SPDX-License-Identifier: MPL-2.0
import { createEffect, onCleanup, onMount } from "solid-js";
import { useTicker, type SceneNode } from "@orbital/jsx";
import * as THREE from "three";

export default function Exhibit() {
  const { frame } = useTicker();
  const labelX = 300;
  let surface: SceneNode | undefined;
  onMount(() => {
    const canvas = surface!.element!;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(canvas.width, canvas.height, false);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-640, 640, 360, -360, 1, 2000);
    camera.position.z = 1000;
    const cube = new THREE.Mesh(new THREE.BoxGeometry(280, 280, 280), new THREE.MeshStandardMaterial({ color: 0x228f93 }));
    cube.name = "jade";
    cube.position.x = -180;
    cube.rotation.x = 0.25;
    const key = new THREE.DirectionalLight(0xffffff, 3);
    key.position.set(-4, 6, 5);
    scene.add(cube, key, new THREE.AmbientLight(0xffffff, 0.65));
    // Register surface, scene and camera here for the production inspector.
    createEffect(() => {
      cube.rotation.y = 0.36 + frame() / 180;
      renderer.render(scene, camera);
    });
    onCleanup(() => {
      cube.geometry.dispose();
      cube.material.dispose();
      renderer.dispose();
    });
  });
  return (
    <stage id="stage1">
      <scene id="exhibit" active width={1280} height={720} workarea={[0, 4]} fill="#182339">
        <surface id="plinth" ref={surface} width={1280} height={720} />
        <text id="label" x={labelX} y={316} width={320} height={88} textAlign="center" textBaseline="middle"
          fontFamily="Arial" fontWeight="bold" fontSize={64} color="#ffffef">JADE</text>
      </scene>
    </stage>
  );
}
