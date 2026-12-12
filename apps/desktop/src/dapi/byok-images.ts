/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Reads the input images of a BYOK request that came over the private socket
// (CLI/MCP). The caller names files, not bytes, so main decides what it may
// read: with a project open, only files inside that project's folder (a
// relative path is relative to it; symlinks and `..` are resolved first);
// with none, the absolute path the caller gave. Only regular PNG/JPEG/WebP
// files within the model's byte cap are read, and their type comes from their
// bytes. The editor's own images arrive as bytes over IPC, not through here.

import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import { ByokError } from "@diffusionstudio/dapi";
import { sniffImage } from "@diffusionstudio/ai-providers";

import type { ByokImage, ByokTarget } from "@diffusionstudio/dapi";
import type { ImageSpec } from "../ai-providers/gateway";

const refuse = (message: string) => new ByokError("invalid-input", "invalid-input", message);

async function resolveInside(path: string, target: ByokTarget): Promise<string> {
  const library = target.kind === "library";
  if (!library && !isAbsolute(path)) throw refuse("An image path must be absolute when no project is open.");
  let real: string;
  try {
    real = await realpath(library && !isAbsolute(path) ? join(target.projectDir, path) : path);
  } catch {
    throw refuse(`Image not found: ${path}`);
  }
  if (library) {
    const root = await realpath(target.projectDir).catch(() => target.projectDir);
    if (real !== root && !real.startsWith(root + sep)) throw refuse(`Image is outside the project folder: ${path}`);
  }
  return real;
}

export async function readImages(value: unknown, target: ByokTarget, spec: ImageSpec): Promise<ByokImage[]> {
  if (!Array.isArray(value) || value.length < spec.min || value.length > spec.max) {
    throw refuse(`Give ${spec.min === spec.max ? spec.min : `${spec.min} to ${spec.max}`} image(s) as [{ "path": "…" }].`);
  }
  const images: ByokImage[] = [];
  for (const entry of value) {
    const path = (entry as { path?: unknown } | null)?.path;
    if (
      typeof entry !== "object" || entry === null || Object.keys(entry).length !== 1 ||
      typeof path !== "string" || !path || path.length > 4096 || path.includes("\0")
    )
      throw refuse('Each image must be { "path": "…" }.');
    const file = await open(await resolveInside(path, target), "r");
    try {
      const info = await file.stat();
      const { size } = info;
      if (!info.isFile() || size === 0 || size > spec.maxBytes) throw refuse(`Image is not a regular file within ${spec.maxBytes} bytes: ${path}`);
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await file.read(bytes, 0, size, 0);
      const mediaType = bytesRead === size ? sniffImage(bytes) : undefined;
      if (!mediaType || !spec.mediaTypes.includes(mediaType)) throw refuse(`Image must be PNG, JPEG or WebP: ${path}`);
      images.push({ bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, size), mediaType });
    } finally {
      await file.close();
    }
  }
  return images;
}
