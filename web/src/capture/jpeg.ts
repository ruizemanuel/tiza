/*
 * The size of a JPEG photo read from its header, without decoding it: captureSlip looks at it before asking the
 * browser for the photo, so a 50 MP one never takes up its whole bitmap in the phone's memory.
 */

export interface ImageSize { width: number; height: number }

/**
 * Bytes from the start of the file that captureSlip reads. Before the SOF come the APP segments (EXIF with its
 * thumbnail, ICC, MPF), of up to 64 KiB each: in phone photos the SOF is within the first kilobytes.
 */
export const JPEG_HEADER_BYTES = 1 << 20;

/** The SOF0..SOF15 markers that carry the size: not C4 (DHT), C8 (JPG) or CC (DAC), which are in the same range. */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** The markers with no length or payload: TEM and RST0..RST7. */
function isStandalone(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/**
 * The width and height from the SOF (baseline, progressive or any other), as they are in the file: without applying
 * the EXIF orientation, which does not change the number of pixels. It walks the segments from the SOI, skipping each
 * by its length, with the 0xFF fill bytes that the format allows. null (unknown size) if it does not start with SOI,
 * if it ends or is cut off before the SOF, if it reaches the data (SOS) or the end (EOI) without a SOF, if a byte is
 * not where a marker goes, or if the SOF says width or height 0 (the height may come later, in a DNL).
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
      // Length (2), precision (1), height (2), width (2).
      if (length < 7 || i + 7 > bytes.length) return null;
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += length;
  }
  return null;
}
