import type { PixelBuffer } from './pixelBuffer';

/** Separación por defecto: 2 mm a 10 px por mm. */
const DEFAULT_GAP_PX = 20;

/**
 * Pone los casilleros en fila, en el orden dado, con separación blanca de gapPx. Sin rótulos.
 * Cada casillero va a su tamaño, sin escalar, centrado en vertical; el montaje mide de alto
 * lo que el más alto y el resto es blanco opaco.
 */
export function composeMontage(boxes: PixelBuffer[], order: number[], gapPx = DEFAULT_GAP_PX): PixelBuffer {
  if (order.length === 0) throw new RangeError('composeMontage: el orden está vacío');
  const items = order.map((i) => {
    const b = boxes[i];
    if (!b) throw new RangeError(`composeMontage: no hay casillero ${i}`);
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
