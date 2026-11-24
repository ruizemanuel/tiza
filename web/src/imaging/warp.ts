import { applyHomography, type Mat3, type Point, type Rect } from '@tiza/shared';
import type { PixelBuffer } from './pixelBuffer';

// Pixel coordinates: pixel (i, j) covers [i, i + 1) x [j, j + 1) and its centre is at (i + 0.5, j + 0.5),
// the same convention as the corners the detector gives.

/** Rectifies a region of the slip (in mm) into a buffer of pxPerMm pixels per mm. Bilinear sampling. */
export function warpRegion(src: PixelBuffer, slipToImage: Mat3, regionMm: Rect, pxPerMm: number): PixelBuffer {
  const width = Math.round(regionMm.w * pxPerMm);
  const height = Math.round(regionMm.h * pxPerMm);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let oy = 0; oy < height; oy++) {
    for (let ox = 0; ox < width; ox++) {
      const p = applyHomography(slipToImage, {
        x: regionMm.x + (ox + 0.5) / pxPerMm,
        y: regionMm.y + (oy + 0.5) / pxPerMm,
      });
      sampleBilinear(src, p.x - 0.5, p.y - 0.5, data, (oy * width + ox) * 4);
    }
  }
  return { width, height, data };
}

/** Index of pixel (x, y) in `data`, or -1 if it falls outside the photo. */
function offsetOf(src: PixelBuffer, x: number, y: number): number {
  return x >= 0 && y >= 0 && x < src.width && y < src.height ? (y * src.width + x) * 4 : -1;
}

/** Interpolates between the 4 neighbouring centres of (fx, fy), in pixel indices. A neighbour off the photo is opaque white. */
function sampleBilinear(src: PixelBuffer, fx: number, fy: number, out: Uint8ClampedArray, o: number): void {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const ax = fx - x0;
  const ay = fy - y0;
  const i00 = offsetOf(src, x0, y0);
  const i10 = offsetOf(src, x0 + 1, y0);
  const i01 = offsetOf(src, x0, y0 + 1);
  const i11 = offsetOf(src, x0 + 1, y0 + 1);
  const d = src.data;
  const at = (i: number, c: number) => (i < 0 ? 255 : d[i + c]);
  for (let c = 0; c < 4; c++) {
    out[o + c] =
      (1 - ax) * (1 - ay) * at(i00, c) + ax * (1 - ay) * at(i10, c) + (1 - ax) * ay * at(i01, c) + ax * ay * at(i11, c);
  }
}

/**
 * Photo pixels per slip mm, measured at the centre of regionMm: the length in the photo of 1 mm
 * along x and that of 1 mm along y; it returns the smaller (the most compressed direction rules).
 */
export function photoScaleAt(slipToImage: Mat3, regionMm: Rect): number {
  const cx = regionMm.x + regionMm.w / 2;
  const cy = regionMm.y + regionMm.h / 2;
  const span = (a: Point, b: Point) => {
    const p = applyHomography(slipToImage, a);
    const q = applyHomography(slipToImage, b);
    return Math.hypot(q.x - p.x, q.y - p.y);
  };
  return Math.min(
    span({ x: cx - 0.5, y: cy }, { x: cx + 0.5, y: cy }),
    span({ x: cx, y: cy - 0.5 }, { x: cx, y: cy + 0.5 }),
  );
}
