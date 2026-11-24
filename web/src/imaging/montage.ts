import type { PixelBuffer } from './pixelBuffer';

/** Default gap: 2 mm at 10 px per mm. */
const DEFAULT_GAP_PX = 20;

/**
 * Puts the boxes in a row, in the given order, with a white gap of gapPx. No labels.
 * Each box goes at its size, unscaled, centred vertically; the montage is as tall
 * as the tallest and the rest is opaque white.
 */
export function composeMontage(boxes: PixelBuffer[], order: number[], gapPx = DEFAULT_GAP_PX): PixelBuffer {
  if (order.length === 0) throw new RangeError('composeMontage: the order is empty');
  const items = order.map((i) => {
    const b = boxes[i];
    if (!b) throw new RangeError(`composeMontage: there is no box ${i}`);
    return b;
  });
  const width = items.reduce((s, b) => s + b.width, 0) + gapPx * (items.length - 1);
  const height = Math.max(...items.map((b) => b.height));
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let left = 0;
  for (const b of items) {
    const top = Math.floor((height - b.height) / 2);
    const rowBytes = b.width * 4;
    for (let y = 0; y < b.height; y++) {
      const from = y * rowBytes;
      data.set(b.data.subarray(from, from + rowBytes), ((top + y) * width + left) * 4);
    }
    left += b.width + gapPx;
  }
  return { width, height, data };
}
