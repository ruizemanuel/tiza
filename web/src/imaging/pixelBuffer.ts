/** Imagen en memoria: RGBA, 4 bytes por píxel, fila por fila desde arriba. */
export interface PixelBuffer { width: number; height: number; data: Uint8ClampedArray }

/** Lado mayor máximo de una foto cargada: 4096 x 3072 RGBA ocupa 48 MiB. */
export const MAX_PHOTO_SIDE = 4096;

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
 * Decodifica una foto respetando la orientación EXIF y la reduce, si hace falta, para que
 * su lado mayor no pase de MAX_PHOTO_SIDE. Lanza, nombrando el tipo, si no se puede decodificar.
 */
export async function fileToPixelBuffer(file: Blob): Promise<PixelBuffer> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`el navegador no puede decodificar la imagen (tipo: ${file.type || 'desconocido'})`);
  }
  try {
    const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('el navegador no da un contexto 2D');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  } finally {
    bitmap.close();
  }
}
