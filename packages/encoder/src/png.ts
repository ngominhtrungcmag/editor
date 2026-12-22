/* Canvas image encoding helpers. */

export type ImageFormat = 'png' | 'jpeg' | 'webp';

export async function encodeImage(canvas: HTMLCanvasElement | OffscreenCanvas, format: ImageFormat = 'png', quality?: number): Promise<Uint8Array> {
  const mime = format === 'jpeg' ? 'image/jpeg' : `image/${format}`;
  const blob = canvas instanceof OffscreenCanvas
    ? await canvas.convertToBlob({ type: mime, ...(quality === undefined || format === 'png' ? {} : { quality }) })
    : await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error(`Could not encode ${format}`)), mime, quality));
  return new Uint8Array(await blob.arrayBuffer());
}

export const encodePng = (canvas: HTMLCanvasElement | OffscreenCanvas) => encodeImage(canvas, 'png');

export function decodeImage(bytes: Uint8Array, format: ImageFormat = 'png'): Promise<ImageBitmap> {
  const mime = format === 'jpeg' ? 'image/jpeg' : `image/${format}`;
  return createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
}

export const decodePng = (png: Uint8Array) => decodeImage(png, 'png');
