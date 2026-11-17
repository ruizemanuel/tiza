import { LAYOUT_T1, PX_PER_MM, boxRects, type Mat3, type Rect } from '@tiza/shared';
import type { PixelBuffer } from './pixelBuffer';
import { warpRegion } from './warp';

/** Margen de la región enderezada alrededor de los casilleros, en mm. El de `boxesView` (2 mm) deja afuera un corrimiento de 3 mm. */
const MARGIN_MM = 5;
/** Cada borde se busca hasta esta distancia de su posición en LAYOUT_T1, en mm. */
const EDGE_SEARCH_MM = 4;
/** Fracción central del largo del borde sobre la que se promedia la oscuridad: la escritura y el rótulo pesan menos. */
const CENTRAL_FRACTION = 0.6;
/** Un trazo es un máximo local del perfil que sobresale al menos esto (oscuridad de 0 a 255) sobre el fondo de los dos lados. */
const MIN_PROMINENCE = 10;
/** Distancia a cada lado del máximo donde se busca el fondo, en mm: menor que la separación de 2 mm entre casilleros. */
const PROMINENCE_SIDE_MM = 1.5;
/** Medio ancho de la ventana del centroide que ubica el trazo (0,4 mm de ancho), y de la de máximo local, en mm. */
const PEAK_HALF_MM = 0.4;
/**
 * Distancia máxima de un trazo a la curva de desplazamientos (ver `fitEdges`) para tomarlo como el borde, en mm.
 * Menor que la mitad del hueco de 2 mm entre casilleros: el borde del vecino nunca entra.
 */
const FIT_TOL_MM = 0.8;

/** Desplazamiento con signo de cada borde, en mm: lo medido menos LAYOUT_T1, + hacia la derecha y hacia abajo. null: sin trazo. */
export interface BoxEdgeOffsets { left: number | null; right: number | null; top: number | null; bottom: number | null }

/** `maxAbsMm`: el mayor |desplazamiento| de todos los bordes; null si algún borde quedó sin trazo. `missing`: bordes sin trazo. */
export interface BoxEdges { boxes: BoxEdgeOffsets[]; maxAbsMm: number | null; missing: number }

interface Peak { mm: number }

/** 255 menos la luminancia (Rec. 601) de cada píxel. */
function darkness(img: PixelBuffer): Float32Array {
  const out = new Float32Array(img.width * img.height);
  const d = img.data;
  for (let i = 0, o = 0; i < out.length; i++, o += 4) out[i] = 255 - (0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2]);
  return out;
}

/** Primer y último índice de píxel cuyos centros caen en [fromMm, toMm], en un eje de `size` píxeles que empieza en originMm. */
function pixelSpan(originMm: number, fromMm: number, toMm: number, size: number): [number, number] {
  return [
    Math.max(0, Math.ceil((fromMm - originMm) * PX_PER_MM - 0.5)),
    Math.min(size - 1, Math.floor((toMm - originMm) * PX_PER_MM - 0.5)),
  ];
}

/** Oscuridad de cada columna, promediada sobre las filas [r0, r1]. */
function columnProfile(dark: Float32Array, width: number, [r0, r1]: [number, number]): Float64Array {
  const p = new Float64Array(width);
  for (let r = r0; r <= r1; r++) for (let c = 0; c < width; c++) p[c] += dark[r * width + c];
  return p.map((v) => v / (r1 - r0 + 1));
}

/** Oscuridad de cada fila, promediada sobre las columnas [c0, c1]. */
function rowProfile(dark: Float32Array, width: number, height: number, [c0, c1]: [number, number]): Float64Array {
  const p = new Float64Array(height);
  for (let r = 0; r < height; r++) for (let c = c0; c <= c1; c++) p[r] += dark[r * width + c];
  return p.map((v) => v / (c1 - c0 + 1));
}

function minOf(p: Float64Array, from: number, to: number): number | null {
  let min: number | null = null;
  for (let k = Math.max(0, from); k <= Math.min(p.length - 1, to); k++) if (min === null || p[k] < min) min = p[k];
  return min;
}

/** Centro del trazo, en índice fraccionario: centroide del perfil sobre `base` alrededor de i, recentrado una vez. */
function centroid(p: Float64Array, i: number, half: number, base: number): number {
  let c = i;
  for (let pass = 0; pass < 2; pass++) {
    const m = Math.round(c);
    let sw = 0;
    let s = 0;
    for (let k = Math.max(0, m - half); k <= Math.min(p.length - 1, m + half); k++) {
      const w = Math.max(0, p[k] - base);
      sw += w;
      s += w * k;
    }
    if (sw > 0) c = s / sw;
  }
  return c;
}

/**
 * Trazos del perfil, de menor a mayor: máximos locales (el primero de una meseta) que sobresalen MIN_PROMINENCE
 * sobre el mínimo de cada lado. Una mancha ancha no sobresale de sus lados y no cuenta.
 */
function findPeaks(p: Float64Array, toMm: (index: number) => number): Peak[] {
  const side = Math.round(PROMINENCE_SIDE_MM * PX_PER_MM);
  const half = Math.round(PEAK_HALF_MM * PX_PER_MM);
  const peaks: Peak[] = [];
  for (let i = 0; i < p.length; i++) {
    let isMax = true;
    for (let k = Math.max(0, i - half); k <= Math.min(p.length - 1, i + half) && isMax; k++) {
      if (k < i ? p[k] >= p[i] : p[k] > p[i]) isMax = false;
    }
    if (!isMax) continue;
    const left = minOf(p, i - side, i - 1);
    const right = minOf(p, i + 1, i + side);
    const base = Math.max(left ?? right ?? p[i], right ?? left ?? p[i]);
    if (p[i] - base < MIN_PROMINENCE) continue;
    peaks.push({ mm: toMm(centroid(p, i, half, base)) });
  }
  return peaks.sort((a, b) => a.mm - b.mm);
}

/** Un borde: `u`, su posición a lo largo de la fila de casilleros (mm); `offsets`, los trazos a no más de EDGE_SEARCH_MM, menos su posición en el diseño. */
interface EdgeItem { u: number; offsets: number[] }

function edgeItem(u: number, expected: number, peaks: Peak[]): EdgeItem {
  return { u, offsets: peaks.map((p) => p.mm - expected).filter((d) => Math.abs(d) <= EDGE_SEARCH_MM) };
}

function nearest(offsets: number[], target: number): { value: number; dist: number } | null {
  let best: { value: number; dist: number } | null = null;
  for (const value of offsets) {
    const dist = Math.abs(value - target);
    if (best === null || dist < best.dist) best = { value, dist };
  }
  return best;
}

type Anchor = { u: number; d: number };

/** El polinomio de grado anchors.length - 1 que pasa por los anclajes (Lagrange), evaluado en u. */
function interpolate(anchors: Anchor[], u: number): number {
  let sum = 0;
  for (const [i, a] of anchors.entries()) {
    let term = a.d;
    for (const [j, b] of anchors.entries()) if (j !== i) term *= (u - b.u) / (a.u - b.u);
    sum += term;
  }
  return sum;
}

/**
 * Elige para cada borde a lo sumo un trazo: el más cercano a una curva de desplazamientos δ(u), si está a no más de
 * FIT_TOL_MM; si no, null. El error de la homografía es suave a lo largo de la fila (en las fotos de la Mac, casi una
 * recta de unos 3 mm de punta a punta; un papel combado lo curva), así que el borde del vecino (a 2 mm) y la escritura
 * quedan lejos de la curva. Se prueban las constantes por un candidato, las rectas por dos y las parábolas por tres,
 * de bordes con distinta `u`. Gana la curva que deja más bordes con trazo; a igual cantidad, la de menor suma de
 * distancias, y después la de menos anclajes. Devuelve el desplazamiento medido (no el de la curva) de cada borde.
 */
function fitEdges(items: EdgeItem[]): (number | null)[] {
  const pick = (anchors: Anchor[]) => items.map((it) => {
    const n = nearest(it.offsets, interpolate(anchors, it.u));
    return n !== null && n.dist <= FIT_TOL_MM ? n : null;
  });
  let best: { anchors: Anchor[]; inliers: number; spread: number } | null = null;
  for (const anchors of curves(items)) {
    const chosen = pick(anchors).filter((n) => n !== null);
    const inliers = chosen.length;
    const spread = chosen.reduce((s, n) => s + n.dist, 0);
    if (
      best === null
      || inliers > best.inliers
      || (inliers === best.inliers && spread < best.spread - 1e-9)
      || (inliers === best.inliers && Math.abs(spread - best.spread) <= 1e-9 && anchors.length < best.anchors.length)
    ) best = { anchors, inliers, spread };
  }
  if (best === null) return items.map(() => null);
  return pick(best.anchors).map((n) => (n === null ? null : n.value));
}

/** Los anclajes de cada curva a probar: uno, dos o tres candidatos de bordes distintos con `u` distintas. */
function* curves(items: EdgeItem[]): Generator<Anchor[]> {
  const points = items.flatMap((it, item) => it.offsets.map((d) => ({ item, u: it.u, d })));
  const apart = (p: (typeof points)[number], q: (typeof points)[number]) => p.item !== q.item && p.u !== q.u;
  for (const [i, p] of points.entries()) {
    yield [p];
    for (let j = i + 1; j < points.length; j++) {
      const q = points[j];
      if (!apart(p, q)) continue;
      yield [p, q];
      for (let k = j + 1; k < points.length; k++) {
        const r = points[k];
        if (apart(p, r) && apart(q, r)) yield [p, q, r];
      }
    }
  }
}

/**
 * Dónde caen los bordes impresos de los casilleros en la tira enderezada con `slipToImage`. Endereza a PX_PER_MM la
 * región de los casilleros con MARGIN_MM de margen. Los bordes izquierdo y derecho salen del perfil de oscuridad por
 * columna, promediado sobre el 60 % central del alto de los casilleros (todos comparten filas); el superior y el
 * inferior de cada casillero, del perfil por fila sobre el 60 % central de su ancho. Cada eje se resuelve con
 * `fitEdges`: en x, los 2·boxCount bordes con su posición x; en y, los superiores e inferiores con el centro x de su casillero.
 */
export function measureBoxEdges(photo: PixelBuffer, slipToImage: Mat3, boxCount: number): BoxEdges {
  const boxes = boxRects(LAYOUT_T1, boxCount);
  const first = boxes[0];
  const last = boxes[boxes.length - 1];
  const region: Rect = {
    x: first.x - MARGIN_MM,
    y: first.y - MARGIN_MM,
    w: last.x + last.w - first.x + 2 * MARGIN_MM,
    h: first.h + 2 * MARGIN_MM,
  };
  const img = warpRegion(photo, slipToImage, region, PX_PER_MM);
  const dark = darkness(img);
  const colMm = (i: number) => region.x + (i + 0.5) / PX_PER_MM;
  const rowMm = (i: number) => region.y + (i + 0.5) / PX_PER_MM;
  const trim = (1 - CENTRAL_FRACTION) / 2;

  const rows = pixelSpan(region.y, first.y + trim * first.h, first.y + (1 - trim) * first.h, img.height);
  const xPeaks = findPeaks(columnProfile(dark, img.width, rows), colMm);
  const x = fitEdges(boxes.flatMap((b) => [edgeItem(b.x, b.x, xPeaks), edgeItem(b.x + b.w, b.x + b.w, xPeaks)]));

  const y = fitEdges(boxes.flatMap((b) => {
    const cols = pixelSpan(region.x, b.x + trim * b.w, b.x + (1 - trim) * b.w, img.width);
    const yPeaks = findPeaks(rowProfile(dark, img.width, img.height, cols), rowMm);
    const center = b.x + b.w / 2;
    return [edgeItem(center, b.y, yPeaks), edgeItem(center, b.y + b.h, yPeaks)];
  }));

  const out = boxes.map((_, k): BoxEdgeOffsets => ({ left: x[2 * k], right: x[2 * k + 1], top: y[2 * k], bottom: y[2 * k + 1] }));

  const all = out.flatMap((b) => [b.left, b.right, b.top, b.bottom]);
  const missing = all.filter((v) => v === null).length;
  return { boxes: out, maxAbsMm: missing > 0 ? null : Math.max(...all.map((v) => Math.abs(v!))), missing };
}
