import { LAYOUT_T1, boxRects, type Mat3 } from '@tiza/shared';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';

const PHOTO_W = 1400;
const PHOTO_H = 760;

/** Inverse of a 3 x 3 matrix by adjugate and determinant. */
function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, (c * h - b * i) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
}

/**
 * Synthetic 1400 x 760 px photo, white background, where box i of T1 (of 5),
 * projected with the homography h, is painted with color (40*i+40, 0, 0).
 * Each pixel is decided by its center, taken to mm with the inverse of h.
 */
export function paintSlip(h: Mat3): PixelBuffer {
  const boxes = boxRects(LAYOUT_T1, 5);
  const inv = invert(h);
  const data = new Uint8ClampedArray(PHOTO_W * PHOTO_H * 4).fill(255);
  for (let py = 0; py < PHOTO_H; py++) {
    for (let px = 0; px < PHOTO_W; px++) {
      const u = px + 0.5;
      const v = py + 0.5;
      const w = inv[6] * u + inv[7] * v + inv[8];
      const x = (inv[0] * u + inv[1] * v + inv[2]) / w;
      const y = (inv[3] * u + inv[4] * v + inv[5]) / w;
      const i = boxes.findIndex((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
      if (i >= 0) {
        const o = (py * PHOTO_W + px) * 4;
        data[o] = 40 * i + 40;
        data[o + 1] = 0;
        data[o + 2] = 0;
      }
    }
  }
  return { width: PHOTO_W, height: PHOTO_H, data };
}

/** An opaque single-color buffer. */
export function solid(w: number, h: number, [r, g, b]: [number, number, number]): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let o = 0; o < data.length; o += 4) {
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = 255;
  }
  return { width: w, height: h, data };
}

/** RGBA of the pixel (x, y). */
export function pixelAt(buf: PixelBuffer, x: number, y: number): number[] {
  const o = (y * buf.width + x) * 4;
  return Array.from(buf.data.subarray(o, o + 4));
}

/** Bytes of a hexadecimal text, as the vectors write them. */
export function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
}

/** Lowercase hexadecimal text; `null` passes as `null`, to compare results that may be missing. */
export function toHex(bytes: Uint8Array | null): string | null {
  return bytes && Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
