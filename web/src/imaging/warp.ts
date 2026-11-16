import { applyHomography, type Mat3, type Point, type Rect } from '@tiza/shared';
import type { PixelBuffer } from './pixelBuffer';

// Coordenadas de píxel: el píxel (i, j) cubre [i, i + 1) x [j, j + 1) y su centro está en (i + 0.5, j + 0.5),
// la misma convención de las esquinas que da el detector.

/** Rectifica una región de la tira (en mm) a un búfer de pxPerMm píxeles por mm. Muestreo bilineal. */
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

/** Índice del píxel (x, y) en `data`, o -1 si cae fuera de la foto. */
function offsetOf(src: PixelBuffer, x: number, y: number): number {
  return x >= 0 && y >= 0 && x < src.width && y < src.height ? (y * src.width + x) * 4 : -1;
}

/** Interpola entre los 4 centros vecinos de (fx, fy), en índices de píxel. Un vecino fuera de la foto vale blanco opaco. */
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
 * Píxeles de la foto por mm de tira, medido en el centro de regionMm: el largo en la foto de 1 mm
 * a lo largo de x y el de 1 mm a lo largo de y; devuelve el menor (manda la dirección más comprimida).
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
