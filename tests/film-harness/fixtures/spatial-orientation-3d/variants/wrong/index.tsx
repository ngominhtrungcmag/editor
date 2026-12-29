// SPDX-License-Identifier: MPL-2.0
import { createEffect, onCleanup, onMount } from "solid-js";
import { useTicker, type SceneNode } from "@orbital/jsx";
import * as THREE from "three";

export default function Sentinel() {
  const { frame } = useTicker();
  let surface: SceneNode | undefined;
  onMount(() => {
    const canvas = surface!.element!;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(canvas.width, canvas.height, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 30);
    camera.position.z = 6;
    const head = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.4, 1.5), new THREE.MeshStandardMaterial({ color: 0x358aa3 }));
    head.name = "sentinel";
    head.rotation.y = Math.PI;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.38, 1, 12), new THREE.MeshStandardMaterial({ color: 0xff6430 }));
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, -0.22, 1.22);
    head.add(nose);
    for (const x of [-0.55, 0.55]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.24), new THREE.MeshBasicMaterial({ color: 0xfff8cc }));
      eye.position.set(x, 0.4, 0.76);
      head.add(eye);
    }
    const disc = new THREE.Mesh(new THREE.CircleGeometry(2.1, 64), new THREE.MeshBasicMaterial({ color: 0x385077 }));
    disc.name = "halo";
    disc.position.z = -1.9;
    const key = new THREE.DirectionalLight(0xffeed0, 3);
    key.position.set(-3, 4, 5);
    scene.add(head, disc, key, new THREE.AmbientLight(0xffffff, 0.9));
    // Register surface, scene and camera here for the production inspector.
    createEffect(() => {
      head.position.y = 0.08 * Math.sin(frame() * Math.PI / 60);
      renderer.render(scene, camera);
    });
    onCleanup(() => {
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          object.material.dispose();
        }
      });
      renderer.dispose();
    });
  });
  return (
    <stage id="stage1">
      <scene id="sentinel" active width={1280} height={720} workarea={[0, 4]} fill="#142034">
        <surface id="portrait" ref={surface} width={1280} height={720} />
      </scene>
    </stage>
  );
}
