/** Imagen en memoria: RGBA, 4 bytes por píxel, fila por fila desde arriba. */
export interface PixelBuffer { width: number; height: number; data: Uint8ClampedArray }

/** Lado mayor máximo de una foto cargada: 4096 x 3072 RGBA ocupa 48 MiB. */
export const MAX_PHOTO_SIDE = 4096;

/**
 * Píxeles máximos de una foto decodificada, antes de reducirla: una de 50 MP (el modo de 50 MP del Moto G32) ocupa
 * unos 200 MB solo en el bitmap. Una del modo de 12 MP de la cámara entra con holgura.
 */
export const MAX_DECODED_PIXELS = 40_000_000;

/**
 * La foto pasa de MAX_DECODED_PIXELS. La captura lo muestra como "La foto es demasiado grande: usá el modo de 12 MP de
 * la cámara", que es también el mensaje.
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

/** Una copia del búfer compuesta sobre blanco, con alfa 255: `c · a / 255 + 255 · (1 − a / 255)` por canal. */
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
 * ImageData sobre los mismos bytes, sin copiar. Solo navegador. Los búferes de este módulo viven sobre
 * un ArrayBuffer común; uno sobre SharedArrayBuffer lo rechaza el propio constructor de ImageData.
 */
export function toImageData(buf: PixelBuffer): ImageData {
  return new ImageData(buf.data as Uint8ClampedArray<ArrayBuffer>, buf.width, buf.height);
}

/** JPEG de un búfer. Solo navegador. */
export async function toJpegBlob(buf: PixelBuffer, quality = 0.8): Promise<Blob> {
  const canvas = new OffscreenCanvas(buf.width, buf.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('el navegador no da un contexto 2D');
  ctx.putImageData(toImageData(buf), 0, 0);
  return canvas.convertToBlob({ type: 'image/jpeg', quality });
}

/**
 * Decodifica una foto respetando la orientación EXIF y la reduce, si hace falta, para que su lado mayor no pase de
 * MAX_PHOTO_SIDE; una imagen con transparencia queda compuesta sobre blanco (`flattenOnWhite`). Lanza, nombrando el
 * tipo y con el error del navegador como `cause`, si no se puede decodificar; y PhotoTooLargeError, antes de dibujarla,
 * si pasa de MAX_DECODED_PIXELS.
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
    if (!ctx) throw new Error('el navegador no da un contexto 2D');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const buf: PixelBuffer = { width, height, data: ctx.getImageData(0, 0, width, height).data };
    return hasTransparency(buf) ? flattenOnWhite(buf) : buf;
  } finally {
    bitmap.close();
  }
}
