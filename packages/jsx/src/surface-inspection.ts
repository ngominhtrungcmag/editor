/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

type Vector = { x: number; y: number; z: number };
type Matrix = { elements: ArrayLike<number> };
type Attribute = { count: number; getX(index: number): number };
type Span = { start: number; count: number };

export interface InspectionMaterial {
  visible?: boolean;
  side?: number;
  opacity?: number;
  transparent?: boolean;
  depthTest?: boolean;
  depthWrite?: boolean;
  alphaTest?: number;
  wireframe?: boolean;
  /** Points: the sprite's size, in world units when `sizeAttenuation` is on, else in pixels. */
  size?: number;
  sizeAttenuation?: boolean;
  isShaderMaterial?: boolean;
}

export interface InspectionGeometry {
  boundingBox?: { min: Vector; max: Vector } | null;
  computeBoundingBox?(): void;
  attributes?: { position?: Attribute & { getY(index: number): number; getZ(index: number): number } };
  index?: Attribute | null;
  drawRange?: Span;
  groups?: (Span & { materialIndex?: number })[];
  isInstancedBufferGeometry?: boolean;
}

export interface InspectionObject {
  matrixWorld: Matrix;
  visible?: boolean;
  name?: string;
  parent?: InspectionObject | null;
  children?: InspectionObject[];
  layers?: { mask: number };
  traverse?(visit: (object: InspectionObject) => void): void;
  geometry?: InspectionGeometry;
  material?: InspectionMaterial | InspectionMaterial[];
  isMesh?: boolean;
  isLine?: boolean;
  isPoints?: boolean;
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  isBatchedMesh?: boolean;
  /** Instanced meshes: how many instances are drawn, and their transforms, 16 numbers each. */
  count?: number;
  instanceMatrix?: { array: ArrayLike<number> };
  morphTargetInfluences?: number[];
}

export interface InspectionScene extends InspectionObject {
  traverse(visit: (object: InspectionObject) => void): void;
  getObjectByName(name: string): InspectionObject | undefined;
  updateMatrixWorld?(force?: boolean): void;
}

export interface InspectionCamera extends InspectionObject {
  projectionMatrix: Matrix;
  matrixWorldInverse?: Matrix;
  updateWorldMatrix?(updateParents: boolean, updateChildren: boolean): void;
  /** Three.js WebGPU cameras use a different clip-depth range. */
  coordinateSystem?: number;
  reversedDepth?: boolean;
}

export type SurfaceDiagnostic = "depth" | "normal" | "silhouette" | "wireframe";

/** Opt-in inspection data on the surface ref. Diagnostic materials are owned by the project's Three.js. */
export interface SurfaceInspection {
  scene: InspectionScene;
  camera: InspectionCamera;
  /** Draw one pass into the surface canvas. A returned callback restores the original drawing and renderer state. */
  diagnostic?(pass: SurfaceDiagnostic): (() => void) | undefined;
}
