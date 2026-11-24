// Hand-built JPEG headers, for the jpegSize and captureSlip tests: only the segments, no image.

/** A segment: 0xFF, the marker, the length in 2 bytes (which counts the 2 of the length) and the payload. */
export function segment(marker: number, payload: Uint8Array | number[] = []): number[] {
  const body = Array.from(payload);
  const length = body.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...body];
}

/** The payload of a SOF: 8-bit precision, height, width and 3 components. */
export function sofPayload(width: number, height: number): number[] {
  return [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
}

/** SOI, the given segments and, if asked, an SOS with a few data bytes and EOI. */
export function jpegBytes(segments: number[][], { scan = true }: { scan?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const tail = scan ? [...segment(0xda, [1, 1, 0, 0, 0x3f, 0]), 0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9] : [];
  return Uint8Array.from([0xff, 0xd8, ...segments.flat(), ...tail]);
}

/** The 16-byte JFIF APP0. */
export const APP0_JFIF = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

/** A baseline JPEG (SOF0) of `width` x `height`, with JFIF, a quantization table and a Huffman table before the SOF. */
export function baselineJpeg(width: number, height: number): Uint8Array<ArrayBuffer> {
  return jpegBytes([APP0_JFIF, segment(0xdb, new Array(65).fill(1)), segment(0xc4, new Array(29).fill(0)), segment(0xc0, sofPayload(width, height))]);
}
