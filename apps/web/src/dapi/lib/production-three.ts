/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { InspectionCamera, InspectionMaterial, InspectionObject, SurfaceInspection } from "@orbital/jsx";

type Vec = { x: number; y: number; z: number };
type Clip = Vec & { w: number };
type Matrix = ArrayLike<number>;
type Bounds = { x: number; y: number }[];
type Measurement = { bounds: Bounds; visible: boolean; depth: number; facing: number; occluded?: number; reason?: never };
type Failure = { reason: string; bounds?: never; occluded?: never };

function transform(m: Matrix, x: number, y: number, z: number, w = 1): Clip {
  return {
    x: m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w,
    y: m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w,
    z: m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w,
    w: m[3]! * x + m[7]! * y + m[11]! * z + m[15]! * w,
  };
}

function inverseCamera(m: Matrix): Matrix | undefined {
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = Array.from(m) as number[];
  const A = e! * i! - h! * f!, B = g! * f! - d! * i!, C = d! * h! - g! * e!;
  const det = a! * A + b! * B + c! * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return undefined;
  const r = [A, h! * c! - b! * i!, b! * f! - e! * c!, 0, B, a! * i! - g! * c!, d! * c! - a! * f!, 0, C, g! * b! - a! * h!, a! * e! - d! * b!, 0].map((n) => n / det);
  const p = transform([...r, 0, 0, 0, 1], x!, y!, z!, 0);
  return [...r, -p.x, -p.y, -p.z, 1];
}

function matrixFor(project: (p: Clip) => Clip, m: Matrix): number[] {
  const result: number[] = [];
  for (let i = 0; i < 16; i += 4) {
    const { x, y, z, w } = project({ x: m[i]!, y: m[i + 1]!, z: m[i + 2]!, w: m[i + 3]! });
    result.push(x, y, z, w);
  }
  return result;
}

function viewProjection(camera: InspectionCamera): ((p: Clip) => Clip) | undefined {
  const inverse = camera.matrixWorldInverse?.elements ?? inverseCamera(camera.matrixWorld.elements);
  if (!inverse) return undefined;
  return (p) => {
    const v = transform(inverse, p.x, p.y, p.z, p.w);
    return transform(camera.projectionMatrix.elements, v.x, v.y, v.z, v.w);
  };
}

export function inspectionCameraMatrix(camera: InspectionCamera): number[] | undefined {
  const project = viewProjection(camera);
  return project && matrixFor(project, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function screen(p: Clip): Vec {
  return { x: (1 + p.x / p.w) / 2, y: (1 - p.y / p.w) / 2, z: p.z / p.w };
}

function between(a: Clip, b: Clip, t: number): Clip {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, w: a.w + (b.w - a.w) * t };
}

function clipPolygon(points: Clip[], planes: ((p: Clip) => number)[]): Clip[] {
  for (const distance of planes) {
    const input = points;
    points = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[i]!, b = input[(i + 1) % input.length]!;
      const u = distance(a), v = distance(b);
      if (u >= 0) points.push(a);
      if ((u < 0) !== (v < 0)) points.push(between(a, b, u / (u - v)));
    }
  }
  return points;
}

function unsupported(object: InspectionObject): string | undefined {
  if (object.isSkinnedMesh) return "Skinned meshes require pose-dependent bounds and are not inspected.";
  if (object.isInstancedMesh || object.isBatchedMesh) return "Instanced and batched meshes are not inspected.";
  if (object.morphTargetInfluences?.some((weight) => weight !== 0)) return "Morphed meshes are not inspected.";
  if (object.isLine || object.isPoints || object.isMesh === false) return "Lines and points are not inspected.";
  return undefined;
}

/** What can be measured as something that hides the subject. */
function measurable(object: InspectionObject): boolean {
  if (object.isSkinnedMesh || object.isBatchedMesh || object.geometry?.isInstancedBufferGeometry) return false;
  if (object.isInstancedMesh && !object.instanceMatrix) return false;
  return !object.morphTargetInfluences?.some((weight) => weight !== 0);
}

function inTree(object: InspectionObject, root: InspectionObject): boolean {
  for (let current: InspectionObject | null | undefined = object; current; current = current.parent) {
    if (current === root) return true;
  }
  return false;
}

function shown(object: InspectionObject, camera: InspectionObject): boolean {
  if (object.layers && camera.layers && !(object.layers.mask & camera.layers.mask)) return false;
  for (let current: InspectionObject | null | undefined = object; current; current = current.parent) {
    if (current.visible === false) return false;
  }
  return true;
}

function geometries(object: InspectionObject): InspectionObject[] {
  const objects: InspectionObject[] = [];
  const add = (child: InspectionObject) => { if (child.geometry) objects.push(child); };
  if (object.traverse) object.traverse(add);
  else add(object);
  return objects;
}

// Each face is clipped in homogeneous coordinates; x/y stay unbounded.
const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];

function projectedBox(object: InspectionObject, matrix: Matrix, planes: ((p: Clip) => number)[]): Vec[] {
  const geometry = object.geometry!;
  if (!geometry.boundingBox) geometry.computeBoundingBox?.();
  const bounds = geometry.boundingBox;
  if (!bounds) return [];
  const { min, max } = bounds;
  const corners = [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => transform(matrix, x, y, z))));
  if (corners.some((p) => !Number.isFinite(p.x + p.y + p.z + p.w))) return [];
  return faces.flatMap((face) => clipPolygon(face.map((i) => corners[i]!), planes).map(screen));
}

function edges(points: Vec[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x); right = Math.max(right, p.x);
    top = Math.min(top, p.y); bottom = Math.max(bottom, p.y);
  }
  return { left, right, top, bottom };
}

type Triangle = [Vec, Vec, Vec];

function triangles(object: InspectionObject, matrix: Matrix, planes: ((p: Clip) => number)[], blockers: boolean, visit: (tri: Triangle) => void): void {
  const geometry = object.geometry!;
  const positions = geometry.attributes?.position;
  if (!positions) return;
  const index = geometry.index;
  const count = index?.count ?? positions.count;
  const range = geometry.drawRange ?? { start: 0, count };
  const materials = Array.isArray(object.material) ? object.material : undefined;
  const spans = materials ? geometry.groups ?? [] : [{ start: 0, count, materialIndex: 0 }];
  const cache: (Clip | undefined)[] = [];
  function vertex(i: number): Clip {
    const j = index ? index.getX(i) : i;
    return cache[j] ??= transform(matrix, positions!.getX(j), positions!.getY(j), positions!.getZ(j));
  }
  for (const span of spans) {
    const material = materials ? materials[span.materialIndex ?? 0] : object.material as InspectionMaterial | undefined;
    if (materials && !material || material?.visible === false || material?.opacity === 0) continue;
    if (blockers && (material?.transparent || material?.alphaTest || material?.depthWrite === false || material?.depthTest === false || material?.wireframe)) continue;
    const end = Math.min(count, range.start + range.count, span.start + span.count);
    for (let i = Math.max(range.start, span.start); i + 2 < end; i += 3) {
      const polygon = clipPolygon([vertex(i), vertex(i + 1), vertex(i + 2)], planes).map(screen);
      for (let j = 1; j + 1 < polygon.length; j++) {
        const a = polygon[0]!, b = polygon[j]!, c = polygon[j + 1]!;
        const winding = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (!winding || (material?.side !== 2 && (material?.side === 1 ? winding < 0 : winding > 0))) continue;
        visit([a, b, c]);
      }
    }
  }
}

function sampleDepth(p: { x: number; y: number }, [a, b, c]: Triangle): number | undefined {
  const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - a.x, vy = c.y - a.y;
  const px = p.x - a.x, py = p.y - a.y;
  const cross = ux * vy - uy * vx;
  const s = (px * vy - py * vx) / cross, t = (ux * py - uy * px) / cross;
  if (s < -1e-9 || t < -1e-9 || 1 - s - t < -1e-9) return undefined;
  return a.z + s * (b.z - a.z) + t * (c.z - a.z);
}

export function inspectThree({ scene, camera }: SurfaceInspection, name: string): Measurement | Failure {
  const object = scene.getObjectByName(name);
  if (!object) return { reason: `No object named "${name}" in the registered 3D scene.` };
  scene.updateMatrixWorld?.();
  camera.updateWorldMatrix?.(true, false);
  const cm = camera.matrixWorld.elements;
  const project = viewProjection(camera);
  if (!project) return { reason: "The registered 3D camera has a singular transform." };
  const depthPlanes = [(p: Clip) => p.w - 1e-7, (p: Clip) => p.w - p.z, (p: Clip) => camera.coordinateSystem === 2001 || camera.reversedDepth ? p.z : p.w + p.z];
  const meshes = geometries(object);
  if (!meshes.length) return { reason: `Object "${name}" has no mesh geometry.` };
  for (const mesh of meshes) {
    const reason = unsupported(mesh);
    if (reason) return { reason };
    if (!mesh.geometry?.boundingBox && !mesh.geometry?.computeBoundingBox) return { reason: `Object "${name}" has no inspectable bounding box.` };
  }

  const matrices = new Map<InspectionObject, number[]>();
  const matrix = (mesh: InspectionObject) => {
    const cached = matrices.get(mesh);
    if (cached) return cached;
    const result = matrixFor(project, mesh.matrixWorld.elements);
    matrices.set(mesh, result);
    return result;
  };
  const boundsFor = (mesh: InspectionObject) => projectedBox(mesh, matrix(mesh), depthPlanes);
  const points = meshes.flatMap(boundsFor);
  const { left, right, top, bottom } = edges(points);
  const bounds = points.length ? [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }] : [];
  const world = object.matrixWorld.elements;
  const x = cm[12]! - world[12]!, y = cm[13]! - world[13]!, z = cm[14]! - world[14]!;
  const depth = Math.hypot(x, y, z);
  const forward = Math.hypot(world[8]!, world[9]!, world[10]!);
  if (!(depth * forward > 0)) return { reason: `Facing is undefined for "${name}" at the camera or with a collapsed +Z axis.` };
  const cosine = (x * world[8]! + y * world[9]! + z * world[10]!) / (depth * forward);
  const facing = Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;

  const near = camera.reversedDepth ? -1 : 1;
  const samples: { x: number; y: number; subject: number; blocker: number }[] = [];
  if (left < 1 && right > 0 && top < 1 && bottom > 0 && right > left && bottom > top) {
    const l = Math.max(0, left), r = Math.min(1, right), t = Math.max(0, top), b = Math.min(1, bottom);
    for (let row = 0; row < 9; row++) for (let column = 0; column < 9; column++) {
      samples.push({ x: l + (column + 0.5) * (r - l) / 9, y: t + (row + 0.5) * (b - t) / 9, subject: Infinity, blocker: Infinity });
    }
  }

  function measure(mesh: InspectionObject, key: "subject" | "blocker"): boolean {
    const box = edges(boundsFor(mesh));
    const candidates = samples.filter((p) => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom && (key === "subject" || Number.isFinite(p.subject)));
    if (!candidates.length) return false;
    if (!mesh.geometry?.attributes?.position) return true;
    triangles(mesh, matrix(mesh), depthPlanes, key === "blocker", (tri) => {
      const box = edges(tri);
      for (const p of candidates) {
        if (p.x < box.left || p.x > box.right || p.y < box.top || p.y > box.bottom) continue;
        const z = sampleDepth(p, tri);
        if (z !== undefined) p[key] = Math.min(p[key], z * near);
      }
    });
    return false;
  }

  const visibleMeshes = meshes.filter((mesh) => shown(mesh, camera));
  let unknown = false;
  for (const mesh of visibleMeshes) unknown = measure(mesh, "subject") || unknown;
  const covered = samples.filter((p) => Number.isFinite(p.subject));
  // Points are square sprites. Only attenuated ones have a size that does not depend on the canvas's pixels.
  function measurePoints(points: InspectionObject): boolean {
    const material = points.material;
    const positions = points.geometry!.attributes?.position;
    if (material && !Array.isArray(material) && (material.visible === false || material.opacity === 0 || material.transparent || material.alphaTest || material.depthWrite === false)) return false;
    if (!positions || !material || Array.isArray(material) || material.isShaderMaterial || !material.sizeAttenuation || material.size === undefined) return true;
    const view = matrix(points);
    const aspect = Math.abs(camera.projectionMatrix.elements[0]! / camera.projectionMatrix.elements[5]!);
    const range = points.geometry!.drawRange ?? { start: 0, count: positions.count };
    for (let i = range.start; i < Math.min(positions.count, range.start + range.count); i++) {
      const clip = transform(view, positions.getX(i), positions.getY(i), positions.getZ(i));
      if (depthPlanes.some((plane) => plane(clip) < 0)) continue;
      const centre = screen(clip);
      // Three attenuates perspective points by size * (height / 2) / distance; an orthographic camera (w = 1) does not.
      const half = camera.projectionMatrix.elements[15] === 0 ? material.size / (4 * clip.w) : undefined;
      if (half === undefined) return true;
      for (const p of samples) {
        if (Math.abs(p.x - centre.x) <= half * aspect && Math.abs(p.y - centre.y) <= half) p.blocker = Math.min(p.blocker, centre.z * near);
      }
    }
    return false;
  }

  if (covered.length) scene.traverse((mesh) => {
    if (!mesh.geometry || meshes.includes(mesh) || inTree(mesh, object) || !shown(mesh, camera)) return;
    // A WebGL line is one pixel wide: it cannot hide a meaningful share of anything.
    if (mesh.isLine) return;
    if (!measurable(mesh)) unknown = true;
    else if (mesh.isPoints) unknown = measurePoints(mesh) || unknown;
    else if (mesh.isMesh === false) unknown = true;
    else if (mesh.isInstancedMesh) {
      const base = matrix(mesh);
      const all = mesh.instanceMatrix!.array;
      for (let i = 0; i < (mesh.count ?? all.length / 16); i++) {
        const own = Array.from({ length: 16 }, (_, j) => all[i * 16 + j]!);
        matrices.set(mesh, matrixFor((p) => transform(base, p.x, p.y, p.z, p.w), own));
        unknown = measure(mesh, "blocker") || unknown;
      }
      matrices.set(mesh, base);
    } else unknown = measure(mesh, "blocker") || unknown;
  });
  const occluded = covered.length && !unknown ? covered.filter((p) => p.blocker + 1e-6 < p.subject).length / covered.length : undefined;
  // The grid estimates occlusion, not visibility: narrow geometry can land between samples.
  const visible = visibleMeshes.some((mesh) => {
    if (Array.isArray(mesh.material) ? mesh.material.every((m) => m.visible === false || m.opacity === 0) : mesh.material?.visible === false || mesh.material?.opacity === 0) return false;
    const b = edges(boundsFor(mesh));
    return b.left < 1 && b.right > 0 && b.top < 1 && b.bottom > 0 && b.right > b.left && b.bottom > b.top;
  });
  return { bounds, visible, depth, facing, ...(occluded === undefined ? {} : { occluded }) };
}
