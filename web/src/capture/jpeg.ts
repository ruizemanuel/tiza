/*
 * El tamaño de una foto JPEG leído de su encabezado, sin decodificarla: captureSlip lo mira antes de pedirle la foto al
 * navegador, así una de 50 MP nunca ocupa su bitmap entero en la memoria del teléfono.
 */

export interface ImageSize { width: number; height: number }

/**
 * Bytes del principio del archivo que lee captureSlip. Antes del SOF van los segmentos APP (EXIF con su miniatura, ICC,
 * MPF), de hasta 64 KiB cada uno: en las fotos de los teléfonos el SOF queda en los primeros kilobytes.
 */
export const JPEG_HEADER_BYTES = 1 << 20;

/** Los marcadores SOF0..SOF15 que traen el tamaño: no C4 (DHT), C8 (JPG) ni CC (DAC), que están en el mismo rango. */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** Los marcadores sin largo ni carga: TEM y RST0..RST7. */
function isStandalone(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/**
 * El ancho y el alto del SOF (base, progresivo o cualquier otro), tal como están en el archivo: sin aplicar la
 * orientación EXIF, que no cambia la cantidad de píxeles. Recorre los segmentos desde el SOI saltando cada uno por su
 * largo, con los bytes de relleno 0xFF que admite el formato. null (tamaño desconocido) si no empieza con SOI, si
 * termina o se corta antes del SOF, si llega a los datos (SOS) o al final (EOI) sin un SOF, si un byte no está donde
 * va un marcador, o si el SOF dice ancho o alto 0 (el alto puede venir después, en un DNL).
 */
export function jpegSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i++;
    if (i >= bytes.length) return null;
    const marker = bytes[i++];
    if (isStandalone(marker)) continue;
    if (marker === 0x00 || marker === 0xd8 || marker === 0xd9 || marker === 0xda) return null;
    if (i + 2 > bytes.length) return null;
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2) return null;
    if (isStartOfFrame(marker)) {
      // Largo (2), precisión (1), alto (2), ancho (2).
      if (length < 7 || i + 7 > bytes.length) return null;
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += length;
  }
  return null;
}
