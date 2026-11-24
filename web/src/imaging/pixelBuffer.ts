/** An in-memory image: RGBA, 4 bytes per pixel, row by row from the top. */
export interface PixelBuffer { width: number; height: number; data: Uint8ClampedArray }

/** Maximum longer side of a loaded photo: 4096 x 3072 RGBA takes 48 MiB. */
export const MAX_PHOTO_SIDE = 4096;

/**
 * Maximum pixels of a decoded photo, before shrinking it: a 50 MP one (the Moto G32's 50 MP mode) takes about 200 MB
 * in the bitmap alone. One from the camera's 12 MP mode fits easily.
 */
export const MAX_DECODED_PIXELS = 40_000_000;

/**
 * The photo exceeds MAX_DECODED_PIXELS. The capture shows it as "La foto es demasiado grande: usá el modo de 12 MP de
 * la cámara", which is also the message.
 */
export class PhotoTooLargeError extends Error {
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    super('La foto es demasiado grande: usá el modo de 12 MP de la cámara');
    this.name = 'PhotoTooLargeError';
    this.width = width;
    this.height = height;
  }
}

/** A copy of the buffer composited over white, with alpha 255: `c · a / 255 + 255 · (1 − a / 255)` per channel. */
export function flattenOnWhite(buf: PixelBuffer): PixelBuffer {
  const data = new Uint8ClampedArray(buf.data.length);
  const d = buf.data;
  for (let o = 0; o < d.length; o += 4) {
    const a = d[o + 3];
    for (let c = 0; c < 3; c++) data[o + c] = (d[o + c] * a + 255 * (255 - a)) / 255;
    data[o + 3] = 255;
  }
  return { width: buf.width, height: buf.height, data };
}

function hasTransparency(buf: PixelBuffer): boolean {
  for (let o = 3; o < buf.data.length; o += 4) if (buf.data[o] !== 255) return true;
  return false;
}

/**
 * ImageData over the same bytes, without copying. Browser only. This module's buffers live on a common
 * ArrayBuffer; one on a SharedArrayBuffer is rejected by the ImageData constructor itself.
 */
export function toImageData(buf: PixelBuffer): ImageData {
  return new ImageData(buf.data as Uint8ClampedArray<ArrayBuffer>, buf.width, buf.height);
}

/** JPEG of a buffer. Browser only. */
export async function toJpegBlob(buf: PixelBuffer, quality = 0.8): Promise<Blob> {
  const canvas = new OffscreenCanvas(buf.width, buf.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('the browser does not provide a 2D context');
  ctx.putImageData(toImageData(buf), 0, 0);
  return canvas.convertToBlob({ type: 'image/jpeg', quality });
}

/**
 * Decodes a photo respecting the EXIF orientation and shrinks it, if needed, so its longer side does not exceed
 * MAX_PHOTO_SIDE; an image with transparency is composited over white (`flattenOnWhite`). It throws, naming the
 * type and with the browser's error as `cause`, if it cannot be decoded; and PhotoTooLargeError, before drawing it,
 * if it exceeds MAX_DECODED_PIXELS.
 */
export async function fileToPixelBuffer(file: Blob): Promise<PixelBuffer> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (cause) {
    throw new Error(`el navegador no puede decodificar la imagen (tipo: ${file.type || 'desconocido'})`, { cause });
  }
  try {
    if (bitmap.width * bitmap.height > MAX_DECODED_PIXELS) throw new PhotoTooLargeError(bitmap.width, bitmap.height);
    const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('the browser does not provide a 2D context');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const buf: PixelBuffer = { width, height, data: ctx.getImageData(0, 0, width, height).data };
    return hasTransparency(buf) ? flattenOnWhite(buf) : buf;
  } finally {
    bitmap.close();
  }
}
