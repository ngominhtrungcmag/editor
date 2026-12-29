/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from "vitest";
import { inspectThree } from "./production-three";

import type { InspectionCamera, InspectionObject, InspectionScene } from "@orbital/jsx";

const affine = (x = 0, y = 0, z = 0, turn = 1) => ({ elements: [turn, 0, 0, 0, 0, 1, 0, 0, 0, 0, turn, 0, x, y, z, 1] });
const perspective: InspectionCamera = { matrixWorld: affine(), projectionMatrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -11 / 9, -1, 0, 0, -20 / 9, 0] } };
const ortho: InspectionCamera = { matrixWorld: affine(), projectionMatrix: { elements: [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, -2 / 9, 0, 0, 0, -11 / 9, 1] } };

function plane(name: string, x: number, z: number, turn = 1): InspectionObject {
  const points = [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, -1, 0], [1, 1, 0], [-1, 1, 0]];
  return {
    name, matrixWorld: affine(x, 0, z, turn), material: { side: 2 },
    geometry: {
      boundingBox: { min: { x: -1, y: -1, z: 0 }, max: { x: 1, y: 1, z: 0 } },
      attributes: { position: { count: points.length, getX: (i) => points[i]![0]!, getY: (i) => points[i]![1]!, getZ: (i) => points[i]![2]! } },
    },
  };
}

function scene(...children: InspectionObject[]): InspectionScene {
  return { matrixWorld: affine(), children, getObjectByName: (name) => children.find((object) => object.name === name), traverse: (visit) => children.forEach(visit) };
}

describe("film surface inspection", () => {
  it("projects a known perspective camera and reports distance and facing", () => {
    const subject = plane("subject", 0, -4);
    expect(inspectThree({ scene: scene(subject), camera: perspective }, "subject")).toMatchObject({
      bounds: [{ x: 0.375, y: 0.375 }, { x: 0.625, y: 0.375 }, { x: 0.625, y: 0.625 }, { x: 0.375, y: 0.625 }],
      visible: true, depth: 4, facing: 0, occluded: 0,
    });
  });

  it("does not mirror an object behind the camera into the frame", () => {
    const subject = plane("subject", 0, 4);
    expect(inspectThree({ scene: scene(subject), camera: perspective }, "subject")).toMatchObject({ bounds: [], visible: false, facing: 180 });
  });

  it("retains off-frame bounds and measures the +Z facing of a turned object", () => {
    const subject = plane("subject", 2, -4, -1);
    expect(inspectThree({ scene: scene(subject), camera: ortho }, "subject")).toMatchObject({
      bounds: [{ x: 0.75, y: 0.25 }, { x: 1.25, y: 0.25 }, { x: 1.25, y: 0.75 }, { x: 0.75, y: 0.75 }],
      visible: true, facing: expect.closeTo(180 - Math.atan(1 / 2) * 180 / Math.PI),
    });
    const turned = plane("turned", 0, -4, -1);
    expect(inspectThree({ scene: scene(turned), camera: ortho }, "turned")).toMatchObject({ facing: 180 });
  });

  it("samples real geometry and ignores a closer object whose triangles miss the subject", () => {
    const subject = plane("subject", 0, -4);
    const cover = plane("cover", 0, -2);
    expect(inspectThree({ scene: scene(subject, cover), camera: perspective }, "subject")).toMatchObject({ occluded: 1, visible: true });
    cover.geometry!.drawRange = { start: 0, count: 0 };
    expect(inspectThree({ scene: scene(subject, cover), camera: perspective }, "subject")).toMatchObject({ occluded: 0 });
    delete cover.geometry!.drawRange;
    const half = plane("half", 1, -2);
    const partial = inspectThree({ scene: scene(subject, half), camera: perspective }, "subject");
    expect(partial.occluded).toBeGreaterThan(0);
    expect(partial.occluded).toBeLessThan(1);
  });

  it("measures occlusion by instanced meshes, lines and points", () => {
    const subject = plane("subject", 0, -4);
    const occluded = (...others: InspectionObject[]) => inspectThree({ scene: scene(subject, ...others), camera: perspective }, "subject").occluded;
    const instances = (z: number) => ({ ...plane("swarm", 0, 0), isMesh: true, isInstancedMesh: true, count: 1, instanceMatrix: { array: affine(0, 0, z).elements } });
    expect(occluded(instances(-2))).toBe(1);
    expect(occluded(instances(-8))).toBe(0);
    expect(occluded({ ...plane("line", 0, -2), isMesh: false, isLine: true })).toBe(0);
    const points = (size: number, sizeAttenuation = true): InspectionObject => ({ ...plane("dust", 0, -2), isMesh: false, isPoints: true, material: { size, sizeAttenuation },
      geometry: { attributes: { position: { count: 1, getX: () => 0, getY: () => 0, getZ: () => 0 } } } });
    expect(occluded(points(4))).toBe(1);
    expect(occluded(points(0.001))).toBeLessThan(0.02); // one pixel-sized point on the centre sample
    expect(occluded(points(4, false))).toBeUndefined();
  });

  it("reports unsupported deforming geometry rather than using bind-pose bounds", () => {
    const subject = { ...plane("subject", 0, -4), isSkinnedMesh: true };
    expect(inspectThree({ scene: scene(subject), camera: perspective }, "subject").reason).toMatch(/skinned/i);
  });
});
