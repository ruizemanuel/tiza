import { LAYOUT_T1, PX_PER_MM, boxRects, type Mat3, type Rect } from '@tiza/shared';
import type { PixelBuffer } from './pixelBuffer';
import { warpRegion } from './warp';

/** Cada borde se busca hasta esta distancia de su posición en LAYOUT_T1, en mm. En las fotos de E6, el casillero 1 llega a ~4,5 mm. */
const EDGE_SEARCH_MM = 6;
/** Margen de la región enderezada alrededor de los casilleros: la búsqueda más el fondo a cada lado de un trazo. */
const MARGIN_MM = 8;
/** Fracción central del largo del borde sobre la que se promedia la oscuridad: la escritura pesa menos. */
const CENTRAL_FRACTION = 0.6;
/**
 * Medio ancho, en mm, de la columna del rótulo que el perfil por fila deja afuera: un dígito de 3,5 mm (unos 2 mm de
 * ancho) centrado en el casillero, con margen para la inclinación.
 */
const LABEL_HALF_MM = 2.5;
/** Un trazo es un máximo local del perfil que sobresale al menos esto (oscuridad de 0 a 255) sobre el fondo de los dos lados. */
const MIN_PROMINENCE = 10;
/** Distancia a cada lado del máximo donde se busca el fondo, en mm: menor que la separación de 2 mm entre casilleros. */
const PROMINENCE_SIDE_MM = 1.5;
/** Medio ancho de la ventana de máximo local, en mm (el trazo mide 0,4). */
const PEAK_HALF_MM = 0.4;
/** El centroide de un trazo toma el tramo sobre la mitad de su altura, hasta esta distancia del máximo, en mm. */
const PEAK_REACH_MM = 1.5;
/** Tolerancia, en mm, sobre la separación de 2 mm entre el borde derecho de un casillero y el izquierdo del siguiente. */
const PAIR_TOL_MM = 0.4;
/**
 * Distancia máxima, en mm, de un trazo a la curva de desplazamientos (ver `fitEdges`) para tomarlo como el borde. Menor
 * que la mitad de los 2 mm entre el borde derecho de un casillero y el izquierdo del siguiente: con la curva bien
 * anclada, un trazo nunca entra en los dos.
 */
const FIT_TOL_MM = 0.8;
/**
 * Dos curvas que dejan los mismos bordes con trazo y cuya suma de distancias difiere menos que esto (mm) explican la
 * fila igual de bien (por ejemplo, la misma escritura repetida en todos los casilleros): decide el lado de afuera.
 */
const SPREAD_BAND_MM = 0.1;

/** Desplazamiento con signo de cada borde, en mm: lo medido menos LAYOUT_T1, + hacia la derecha y hacia abajo. null: sin trazo. */
export interface BoxEdgeOffsets { left: number | null; right: number | null; top: number | null; bottom: number | null }

/**
 * `maxAbsMm`: el mayor |desplazamiento| de todos los bordes; null si algún borde quedó sin trazo (no se puede afirmar
 * que todos cumplen). `maxMeasuredAbsMm`: el mayor sobre los bordes medidos; null si no se midió ninguno.
 * `missing`: bordes sin trazo.
 */
export interface BoxEdges { boxes: BoxEdgeOffsets[]; maxAbsMm: number | null; maxMeasuredAbsMm: number | null; missing: number }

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

/** Oscuridad de cada fila, promediada sobre las columnas de los tramos dados. */
function rowProfile(dark: Float32Array, width: number, height: number, spans: [number, number][]): Float64Array {
  const p = new Float64Array(height);
  let count = 0;
  for (const [c0, c1] of spans) {
    for (let c = c0; c <= c1; c++) {
      count++;
      for (let r = 0; r < height; r++) p[r] += dark[r * width + c];
    }
  }
  return p.map((v) => v / Math.max(1, count));
}

function minOf(p: Float64Array, from: number, to: number): number | null {
  let min: number | null = null;
  for (let k = Math.max(0, from); k <= Math.min(p.length - 1, to); k++) if (min === null || p[k] < min) min = p[k];
  return min;
}

/**
 * Centro del trazo, en índice fraccionario: centroide del perfil sobre `base` en el tramo alrededor del máximo `i`
 * que queda sobre la mitad de su altura. Un borde inclinado da un pico de techo plano más ancho que el trazo: el tramo
 * lo toma entero. Entre dos trazos a 2 mm el perfil baja al fondo, así que el tramo no llega al vecino.
 */
function centroid(p: Float64Array, i: number, base: number): number {
  const half = (p[i] - base) / 2;
  const reach = Math.round(PEAK_REACH_MM * PX_PER_MM);
  let a = i;
  let b = i;
  while (a > 0 && i - a < reach && p[a - 1] - base >= half) a--;
  while (b < p.length - 1 && b - i < reach && p[b + 1] - base >= half) b++;
  let sw = 0;
  let s = 0;
  for (let k = a; k <= b; k++) {
    sw += p[k] - base;
    s += (p[k] - base) * k;
  }
  return s / sw;
}

/**
 * Posiciones (mm) de los trazos del perfil, de menor a mayor: máximos locales (el primero de una meseta) que
 * sobresalen MIN_PROMINENCE sobre el mínimo de cada lado. Una mancha ancha no sobresale de sus lados y no cuenta.
 */
function findPeaks(p: Float64Array, toMm: (index: number) => number): number[] {
  const side = Math.round(PROMINENCE_SIDE_MM * PX_PER_MM);
  const half = Math.round(PEAK_HALF_MM * PX_PER_MM);
  const peaks: number[] = [];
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
    peaks.push(toMm(centroid(p, i, base)));
  }
  return peaks.sort((a, b) => a - b);
}

/**
 * Un borde: `u`, su posición a lo largo de la fila (mm); `offsets`, los trazos a no más de EDGE_SEARCH_MM, menos su
 * posición en el diseño; `outward`, hacia dónde queda el lado de afuera si del otro lado del borde no hay nada impreso
 * dentro de la búsqueda (-1: menor, +1: mayor, 0: hay otro borde a 2 mm).
 */
interface EdgeItem { u: number; offsets: number[]; outward: -1 | 0 | 1 }

function edgeItem(u: number, expected: number, peaks: number[], outward: -1 | 0 | 1): EdgeItem {
  return { u, offsets: peaks.map((mm) => mm - expected).filter((d) => Math.abs(d) <= EDGE_SEARCH_MM), outward };
}

/** Un anclaje de la curva: un desplazamiento `d` en `u` que sale de trazos cuyo borde es seguro. */
interface Anchor { u: number; d: number }

function nearest(offsets: number[], target: number): { value: number; dist: number } | null {
  let best: { value: number; dist: number } | null = null;
  for (const value of offsets) {
    const dist = Math.abs(value - target);
    if (best === null || dist < best.dist) best = { value, dist };
  }
  return best;
}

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

/** Las curvas a probar: por uno, dos o tres anclajes con `u` distintas. */
function* curves(anchors: Anchor[]): Generator<Anchor[]> {
  for (const [i, p] of anchors.entries()) {
    yield [p];
    for (let j = i + 1; j < anchors.length; j++) {
      const q = anchors[j];
      if (q.u === p.u) continue;
      yield [p, q];
      for (let k = j + 1; k < anchors.length; k++) {
        const r = anchors[k];
        if (r.u !== p.u && r.u !== q.u) yield [p, q, r];
      }
    }
  }
}

/**
 * Elige para cada borde a lo sumo un trazo: el más cercano a una curva de desplazamientos δ(u), si está a no más de
 * FIT_TOL_MM; si no, null. El error de la homografía es suave a lo largo de la fila (en las fotos de la Mac, casi una
 * recta de 3 a 4 mm de punta a punta; un papel combado lo curva). Las curvas son constantes, rectas y parábolas que
 * pasan por uno, dos o tres `anchors`: solo trazos cuyo borde no admite otra lectura (ver `measureBoxEdges`).
 * Gana la curva que deja más bordes con trazo. Entre las que dejan los mismos y suman distancias a menos de
 * SPREAD_BAND_MM de la mejor, la de trazos más hacia afuera (dentro de un casillero puede haber escritura; del lado de
 * afuera del borde, no hay nada impreso); después, la de menor suma de distancias y la de menos anclajes.
 * Devuelve el desplazamiento medido (no el de la curva) de cada borde.
 */
function fitEdges(items: EdgeItem[], anchors: Anchor[]): (number | null)[] {
  const pick = (curve: Anchor[]) => items.map((it) => {
    const n = nearest(it.offsets, interpolate(curve, it.u));
    return n !== null && n.dist <= FIT_TOL_MM ? n : null;
  });
  const scored = [...curves(anchors)].map((curve) => {
    const picked = pick(curve);
    let inliers = 0;
    let spread = 0;
    let outward = 0;
    picked.forEach((n, i) => {
      if (n === null) return;
      inliers++;
      spread += n.dist;
      outward += items[i].outward * n.value;
    });
    return { picked, curve, inliers, spread, outward };
  });
  if (scored.length === 0) return items.map(() => null);
  const inliers = Math.max(...scored.map((c) => c.inliers));
  const top = scored.filter((c) => c.inliers === inliers);
  const spread = Math.min(...top.map((c) => c.spread));
  const close = top.filter((c) => c.spread <= spread + SPREAD_BAND_MM);
  close.sort((a, b) => b.outward - a.outward || a.spread - b.spread || a.curve.length - b.curve.length);
  return close[0].picked.map((n) => (n === null ? null : n.value));
}

/**
 * Anclajes de los bordes verticales, en orden a lo largo de la fila: L1, R1, L2, R2, … (casilleros de 32 mm, huecos
 * de 2 mm). Un trazo suelto cerca de un hueco puede ser el borde derecho de un casillero o el izquierdo del siguiente:
 * no ancla. Lo que sí ancla:
 * - un par de trazos separados 2 mm (± PAIR_TOL_MM), sin otro trazo en el medio, en un hueco: el de la izquierda es
 *   Rk y el de la derecha Lk+1;
 * - un trazo junto al borde izquierdo del primer casillero o al derecho del último, que no tienen vecino.
 * Así la curva nunca se apoya en el borde del vecino, y un trazo no se atribuye al borde de al lado salvo que la curva
 * esté errada en 2 mm.
 */
function verticalAnchors(items: EdgeItem[], peaks: number[]): Anchor[] {
  const gap = LAYOUT_T1.box.pitch - LAYOUT_T1.box.w;
  const anchors: Anchor[] = [];
  const outer = [items[0], items[items.length - 1]];
  for (const it of outer) for (const d of it.offsets) anchors.push({ u: it.u, d });
  for (let k = 1; k + 1 < items.length; k += 2) {
    const right = items[k];
    const left = items[k + 1];
    for (const dr of right.offsets) {
      for (const dl of left.offsets) {
        const p = right.u + dr;
        const q = left.u + dl;
        // Separados 2 mm y con el hueco vacío, como en la tira impresa: la escritura dentro de un casillero no hace pares.
        if (Math.abs(q - p - gap) > PAIR_TOL_MM || peaks.some((mm) => mm > p && mm < q)) continue;
        anchors.push({ u: (right.u + left.u) / 2, d: (dr + dl) / 2 });
      }
    }
  }
  return anchors;
}

/**
 * Dónde caen los bordes impresos de los casilleros en la tira enderezada con `slipToImage`. Endereza a PX_PER_MM la
 * región de los casilleros con MARGIN_MM de margen y busca cada borde hasta EDGE_SEARCH_MM de su lugar en LAYOUT_T1.
 * - Izquierdos y derechos: perfil de oscuridad por columna, promediado sobre el 60 % central del alto de los casilleros
 *   (todos comparten filas). Los 2·boxCount bordes se resuelven juntos con `fitEdges`, anclados por `verticalAnchors`.
 * - Superiores e inferiores: perfil por fila sobre el 60 % central del ancho de cada casillero, sin la columna del
 *   rótulo, corrida con el casillero (el rótulo queda arriba del borde superior y no entra). Debajo del inferior no hay nada impreso
 *   dentro de la búsqueda. Los superiores por un lado y los inferiores por otro, cada uno con su curva (pueden correrse
 *   distinto), anclados por cualquiera de sus trazos: dentro de un casillero no hay dos bordes a menos de 22 mm.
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
  // A la izquierda del primer casillero y a la derecha del último no hay nada impreso dentro de la búsqueda.
  const xItems = boxes.flatMap((b, k) => [
    edgeItem(b.x, b.x, xPeaks, k === 0 ? -1 : 0),
    edgeItem(b.x + b.w, b.x + b.w, xPeaks, k === boxes.length - 1 ? 1 : 0),
  ]);
  const x = fitEdges(xItems, verticalAnchors(xItems, xPeaks));

  const yPeaks = boxes.map((b, k) => {
    // El rótulo se corre con el casillero: su columna sale de los bordes izquierdo y derecho medidos; sin ninguno, se
    // deja afuera toda la franja donde podría estar.
    const measured = [x[2 * k], x[2 * k + 1]].filter((v) => v !== null);
    const shift = measured.length === 0 ? 0 : measured.reduce((s, v) => s + v, 0) / measured.length;
    const halfWidth = measured.length === 0 ? LABEL_HALF_MM + EDGE_SEARCH_MM : LABEL_HALF_MM;
    const center = b.x + b.w / 2 + shift;
    const spans = [
      pixelSpan(region.x, b.x + trim * b.w, center - halfWidth, img.width),
      pixelSpan(region.x, center + halfWidth, b.x + (1 - trim) * b.w, img.width),
    ];
    return findPeaks(rowProfile(dark, img.width, img.height, spans), rowMm);
  });
  const horizontal = (edgeY: (b: Rect) => number, outward: -1 | 1) => {
    const items = boxes.map((b, k) => edgeItem(b.x + b.w / 2, edgeY(b), yPeaks[k], outward));
    return fitEdges(items, items.flatMap((it) => it.offsets.map((d) => ({ u: it.u, d }))));
  };
  const top = horizontal((b) => b.y, -1);
  const bottom = horizontal((b) => b.y + b.h, 1);

  const out = boxes.map((_, k): BoxEdgeOffsets => ({ left: x[2 * k], right: x[2 * k + 1], top: top[k], bottom: bottom[k] }));
  const all = out.flatMap((b) => [b.left, b.right, b.top, b.bottom]);
  const measured = all.filter((v) => v !== null).map((v) => Math.abs(v));
  const missing = all.length - measured.length;
  const maxMeasuredAbsMm = measured.length === 0 ? null : Math.max(...measured);
  return { boxes: out, maxAbsMm: missing > 0 ? null : maxMeasuredAbsMm, maxMeasuredAbsMm, missing };
}
