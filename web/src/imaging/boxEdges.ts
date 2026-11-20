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
/**
 * Continuidad: el tramo promediado se parte en CONTINUITY_BANDS franjas, y un trazo cuenta como candidato a borde solo
 * si en cada franja su contraste llega al menos a CONTINUITY_RATIO del contraste en el promedio, a no más de
 * CONTINUITY_REACH_MM de su lugar (el borde puede estar inclinado). El borde impreso cruza todo el tramo; la escritura,
 * casi nunca. El contraste es relativo al papel (ver `contrastAt`): una sombra sobre parte del tramo baja lo que el
 * trazo sobresale en niveles, pero no en proporción al papel que oscurece.
 */
const CONTINUITY_BANDS = 4;
const CONTINUITY_RATIO = 0.6;
const CONTINUITY_REACH_MM = 0.8;
/** Tolerancia, en mm, sobre la separación de 2 mm entre el borde derecho de un casillero y el izquierdo del siguiente. */
const PAIR_TOL_MM = 0.4;
/**
 * Un anclaje concuerda con una curva si queda a no más de esto de ella, en mm. Estricto: un par falso (el borde del
 * vecino y escritura a 2 mm de él) queda 2 mm corrido de la curva de los demás.
 */
const ANCHOR_TOL_MM = 0.3;
/**
 * Una curva se acepta si la confirman anclajes en al menos esta cantidad de posiciones además de las que la definen:
 * una recta por dos anclajes, o una parábola por tres, concuerda con ellos siempre, sean verdaderos o no.
 */
const MIN_CONFIRMATION = 1;
/**
 * Un borde toma un trazo solo si hay un anclaje concordante a no más de esto (mm) a lo largo de la fila: la curva no se
 * extrapola lejos de lo que la sostiene. Un paso de casillero: alcanza para los bordes de afuera desde el primer y el
 * último hueco.
 */
const REACH_MM = LAYOUT_T1.box.pitch;
/**
 * Un borde toma un trazo solo si es el único a no más de esto (mm) de la curva elegida. Menor que la mitad de los 2 mm
 * entre el borde derecho de un casillero y el izquierdo del siguiente.
 */
const ASSIGN_TOL_MM = 0.5;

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

/** Oscuridad de cada columna, promediada sobre las filas dadas. */
function columnProfile(dark: Float32Array, width: number, rows: number[]): Float64Array {
  const p = new Float64Array(width);
  for (const r of rows) for (let c = 0; c < width; c++) p[c] += dark[r * width + c];
  return p.map((v) => v / Math.max(1, rows.length));
}

/** Oscuridad de cada fila, promediada sobre las columnas dadas. */
function rowProfile(dark: Float32Array, width: number, height: number, cols: number[]): Float64Array {
  const p = new Float64Array(height);
  for (const c of cols) for (let r = 0; r < height; r++) p[r] += dark[r * width + c];
  return p.map((v) => v / Math.max(1, cols.length));
}

/** Los índices de los tramos [i0, i1], en orden. */
function indices(spans: [number, number][]): number[] {
  return spans.flatMap(([i0, i1]) => Array.from({ length: Math.max(0, i1 - i0 + 1) }, (_, k) => i0 + k));
}

/** `xs` partido en `n` grupos consecutivos de tamaños parejos. */
function bands<T>(xs: T[], n: number): T[][] {
  return Array.from({ length: n }, (_, b) => xs.slice(Math.round((b * xs.length) / n), Math.round(((b + 1) * xs.length) / n)));
}

function minOf(p: Float64Array, from: number, to: number): number | null {
  let min: number | null = null;
  for (let k = Math.max(0, from); k <= Math.min(p.length - 1, to); k++) if (min === null || p[k] < min) min = p[k];
  return min;
}

/** El fondo bajo el índice i: el mayor de los mínimos de cada lado, dentro de PROMINENCE_SIDE_MM. */
function baseAt(p: Float64Array, i: number): number {
  const side = Math.round(PROMINENCE_SIDE_MM * PX_PER_MM);
  const left = minOf(p, i - side, i - 1);
  const right = minOf(p, i + 1, i + side);
  return Math.max(left ?? right ?? p[i], right ?? left ?? p[i]);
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
 * Contraste del perfil en el índice i, relativo al papel: lo que sobresale sobre su fondo (`baseAt`) dividido por lo
 * que le queda al fondo hasta el negro, con la oscuridad de 0 a 255.
 */
function contrastAt(p: Float64Array, i: number, base: number = baseAt(p, i)): number {
  return (p[i] - base) / Math.max(1, 255 - base);
}

/**
 * Posiciones (mm) de los trazos del perfil, de menor a mayor: máximos locales (el primero de una meseta) que
 * sobresalen MIN_PROMINENCE (en niveles) sobre el mínimo de cada lado y que siguen en cada una de las franjas
 * `bandProfiles`, medido por contraste relativo al papel (ver CONTINUITY_RATIO). Una mancha ancha no sobresale de sus
 * lados; un trazo corto no sigue en todas las franjas.
 */
function findPeaks(p: Float64Array, bandProfiles: Float64Array[], toMm: (index: number) => number): number[] {
  const half = Math.round(PEAK_HALF_MM * PX_PER_MM);
  const reach = Math.round(CONTINUITY_REACH_MM * PX_PER_MM);
  const peaks: number[] = [];
  for (let i = 0; i < p.length; i++) {
    let isMax = true;
    for (let k = Math.max(0, i - half); k <= Math.min(p.length - 1, i + half) && isMax; k++) {
      if (k < i ? p[k] >= p[i] : p[k] > p[i]) isMax = false;
    }
    if (!isMax) continue;
    const base = baseAt(p, i);
    if (p[i] - base < MIN_PROMINENCE) continue;
    const contrast = contrastAt(p, i, base);
    const continuous = bandProfiles.every((band) => {
      let best = -Infinity;
      for (let k = Math.max(0, i - reach); k <= Math.min(band.length - 1, i + reach); k++) best = Math.max(best, contrastAt(band, k));
      return best >= CONTINUITY_RATIO * contrast;
    });
    if (continuous) peaks.push(toMm(centroid(p, i, base)));
  }
  return peaks.sort((a, b) => a - b);
}

/** Un borde: `u`, su posición a lo largo de la fila (mm); `offsets`, los trazos a no más de EDGE_SEARCH_MM, menos su posición en el diseño. */
interface EdgeItem { u: number; offsets: number[] }

function edgeItem(u: number, expected: number, peaks: number[]): EdgeItem {
  return { u, offsets: peaks.map((mm) => mm - expected).filter((d) => Math.abs(d) <= EDGE_SEARCH_MM) };
}

/** Un anclaje de la curva: un desplazamiento `d` en `u`. */
interface Anchor { u: number; d: number }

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

/** Los anclajes que concuerdan con la curva: en cada `u`, el más cercano a no más de ANCHOR_TOL_MM. */
function agreeing(curve: Anchor[], anchors: Anchor[]): Anchor[] {
  const best = new Map<number, { a: Anchor; dist: number }>();
  for (const a of anchors) {
    const dist = Math.abs(a.d - interpolate(curve, a.u));
    if (dist > ANCHOR_TOL_MM) continue;
    const prev = best.get(a.u);
    if (prev === undefined || dist < prev.dist) best.set(a.u, { a, dist });
  }
  return [...best.values()].map((v) => v.a).sort((p, q) => p.u - q.u);
}

/** La curva que pasa por los anclajes: constante, recta o parábola de mínimos cuadrados (con 3 o más). */
function refit(anchors: Anchor[]): (u: number) => number {
  if (anchors.length <= 2) return (u) => interpolate(anchors, u);
  const mean = anchors.reduce((s, a) => s + a.u, 0) / anchors.length;
  // Ecuaciones normales de d = c0 + c1·t + c2·t², con t = u - mean.
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const v = [0, 0, 0];
  for (const a of anchors) {
    const t = a.u - mean;
    const row = [1, t, t * t];
    for (let i = 0; i < 3; i++) {
      v[i] += row[i] * a.d;
      for (let j = 0; j < 3; j++) m[i][j] += row[i] * row[j];
    }
  }
  const det = (x: number[][]) =>
    x[0][0] * (x[1][1] * x[2][2] - x[1][2] * x[2][1]) - x[0][1] * (x[1][0] * x[2][2] - x[1][2] * x[2][0])
    + x[0][2] * (x[1][0] * x[2][1] - x[1][1] * x[2][0]);
  const d = det(m);
  const c = [0, 1, 2].map((k) => det(m.map((r, i) => r.map((val, j) => (j === k ? v[i] : val)))) / d);
  return (u) => c[0] + c[1] * (u - mean) + c[2] * (u - mean) ** 2;
}

/**
 * Elige para cada borde a lo sumo un trazo. El error de la homografía es suave a lo largo de la fila (en las fotos de
 * E6, una curva de 3 a 5 mm de punta a punta): se prueban constantes, rectas y parábolas por uno, dos o tres
 * `anchors` y se elige por concordancia, no por cuántos bordes reciben un trazo:
 * 1. más posiciones concordantes, y después más posiciones que confirman, además de las que definen la curva (una
 *    parábola por tres anclajes concuerda con ellos siempre);
 * 2. la curva final se ajusta por todos los anclajes concordantes (`refit`);
 * 3. si otra curva igual de buena por (1) da otra asignación, esa asignación es ambigua: esos bordes quedan null;
 * 4. un borde toma un trazo si es el único a no más de ASSIGN_TOL_MM de la curva y hay un anclaje concordante a no
 *    más de REACH_MM; si no, null.
 * Si la mejor curva no tiene MIN_CONFIRMATION posiciones que la confirmen, todo null: nada contrasta sus anclajes, y
 * otra curva con menos concordancia no es más confiable.
 * `forcedNull`: bordes que ya se sabe ambiguos. Devuelve el desplazamiento medido (no el de la curva) de cada borde.
 */
function fitEdges(items: EdgeItem[], anchors: Anchor[], forcedNull: ReadonlySet<number> = new Set()): (number | null)[] {
  let bestScore: [number, number] | null = null;
  const tied = new Map<string, Anchor[]>();
  for (const curve of curves(anchors)) {
    const inliers = agreeing(curve, anchors);
    const score: [number, number] = [inliers.length, inliers.length - curve.length];
    const cmp = bestScore === null ? 1 : score[0] - bestScore[0] || score[1] - bestScore[1];
    if (cmp < 0) continue;
    if (cmp > 0) {
      bestScore = score;
      tied.clear();
    }
    tied.set(inliers.map((a) => `${a.u}:${a.d}`).join('|'), inliers);
  }
  if (bestScore === null || bestScore[1] < MIN_CONFIRMATION) return items.map(() => null);
  const assignments = [...tied.values()].map((inliers) => {
    const curve = refit(inliers);
    return items.map((it) => {
      if (!inliers.some((a) => Math.abs(a.u - it.u) <= REACH_MM)) return null;
      const near = it.offsets.filter((d) => Math.abs(d - curve(it.u)) <= ASSIGN_TOL_MM);
      return near.length === 1 ? near[0] : null;
    });
  });
  return items.map((_, i) => {
    if (forcedNull.has(i)) return null;
    const v = assignments[0][i];
    return assignments.every((a) => a[i] === v) ? v : null;
  });
}

/**
 * Anclajes de los bordes verticales, en orden a lo largo de la fila: L1, R1, L2, R2, … (casilleros de 32 mm, huecos
 * de 2 mm). Solo anclan los pares de trazos de un hueco separados 2 mm (± PAIR_TOL_MM) y sin otro trazo en el medio,
 * como en la tira impresa: el de la izquierda es Rk y el de la derecha Lk+1. Un trazo suelto no ancla, tampoco junto
 * al primer o al último borde (puede ser escritura dentro del casillero). Un par puede ser falso: el borde de un
 * casillero y escritura a 2 mm de él, adentro. Si comparte un trazo con otro par del mismo hueco, ese hueco es ambiguo:
 * no ancla y sus dos bordes van en `ambiguous` (quedan null). Si no comparte, queda 2 mm corrido de la curva que forman
 * los demás huecos y no concuerda con ella (ANCHOR_TOL_MM).
 */
function verticalAnchors(items: EdgeItem[], peaks: number[]): { anchors: Anchor[]; ambiguous: Set<number> } {
  const gap = LAYOUT_T1.box.pitch - LAYOUT_T1.box.w;
  const anchors: Anchor[] = [];
  const ambiguous = new Set<number>();
  for (let k = 1; k + 1 < items.length; k += 2) {
    const right = items[k];
    const left = items[k + 1];
    const pairs: { p: number; q: number }[] = [];
    for (const dr of right.offsets) {
      for (const dl of left.offsets) {
        const p = right.u + dr;
        const q = left.u + dl;
        if (Math.abs(q - p - gap) <= PAIR_TOL_MM && !peaks.some((mm) => mm > p && mm < q)) pairs.push({ p, q });
      }
    }
    const shared = pairs.some((a, i) => pairs.some((b, j) => j > i && (a.p === b.p || a.q === b.q || a.p === b.q || a.q === b.p)));
    if (shared) {
      ambiguous.add(k);
      ambiguous.add(k + 1);
      continue;
    }
    for (const { p, q } of pairs) anchors.push({ u: (right.u + left.u) / 2, d: (p - right.u + (q - left.u)) / 2 });
  }
  return { anchors, ambiguous };
}

/**
 * Dónde caen los bordes impresos de los casilleros en la tira enderezada con `slipToImage`. Endereza a PX_PER_MM la
 * región de los casilleros con MARGIN_MM de margen y busca cada borde hasta EDGE_SEARCH_MM de su lugar en LAYOUT_T1.
 * Los candidatos son los trazos que cruzan todo el tramo promediado (ver CONTINUITY_RATIO).
 * - Izquierdos y derechos: perfil de oscuridad por columna, promediado sobre el 60 % central del alto de los casilleros
 *   (todos comparten filas). Los 2·boxCount bordes se resuelven juntos con `fitEdges`, anclados por `verticalAnchors`
 *   (con un solo casillero no hay huecos ni anclajes: quedan null; el laboratorio usa de 3 a 5).
 * - Superiores e inferiores: perfil por fila sobre el 60 % central del ancho de cada casillero, sin la columna del
 *   rótulo, los dos corridos con el casillero según sus bordes verticales medidos (el rótulo queda arriba del borde
 *   superior y no entra). Los superiores por un lado y los inferiores por otro, cada uno con su curva (pueden correrse
 *   distinto), anclados por cualquiera de sus trazos. La escritura y la línea de corte (8 mm bajo el borde inferior)
 *   también anclan, pero no concuerdan entre casilleros como el borde; si lo hacen (la misma marca en todos), la
 *   asignación es ambigua y queda null.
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

  const rows = indices([pixelSpan(region.y, first.y + trim * first.h, first.y + (1 - trim) * first.h, img.height)]);
  const xBands = bands(rows, CONTINUITY_BANDS).map((r) => columnProfile(dark, img.width, r));
  const xPeaks = findPeaks(columnProfile(dark, img.width, rows), xBands, colMm);
  const xItems = boxes.flatMap((b) => [edgeItem(b.x, b.x, xPeaks), edgeItem(b.x + b.w, b.x + b.w, xPeaks)]);
  const { anchors, ambiguous } = verticalAnchors(xItems, xPeaks);
  const x = fitEdges(xItems, anchors, ambiguous);

  const yPeaks = boxes.map((b, k) => {
    // El tramo y la columna del rótulo se corren con el casillero, según sus bordes izquierdo y derecho medidos (un
    // casillero corrido 5 mm dejaría parte del tramo fuera de su borde). Sin ninguno medido, el tramo queda en su lugar
    // del diseño y se deja afuera toda la franja donde podría estar el rótulo.
    const measured = [x[2 * k], x[2 * k + 1]].filter((v) => v !== null);
    const shift = measured.length === 0 ? 0 : measured.reduce((s, v) => s + v, 0) / measured.length;
    const halfWidth = measured.length === 0 ? LABEL_HALF_MM + EDGE_SEARCH_MM : LABEL_HALF_MM;
    const left = b.x + shift;
    const center = left + b.w / 2;
    const cols = indices([
      pixelSpan(region.x, left + trim * b.w, center - halfWidth, img.width),
      pixelSpan(region.x, center + halfWidth, left + (1 - trim) * b.w, img.width),
    ]);
    const yBands = bands(cols, CONTINUITY_BANDS).map((c) => rowProfile(dark, img.width, img.height, c));
    return findPeaks(rowProfile(dark, img.width, img.height, cols), yBands, rowMm);
  });
  const horizontal = (edgeY: (b: Rect) => number) => {
    const items = boxes.map((b, k) => edgeItem(b.x + b.w / 2, edgeY(b), yPeaks[k]));
    return fitEdges(items, items.flatMap((it) => it.offsets.map((d) => ({ u: it.u, d }))));
  };
  const top = horizontal((b) => b.y);
  const bottom = horizontal((b) => b.y + b.h);

  const out = boxes.map((_, k): BoxEdgeOffsets => ({ left: x[2 * k], right: x[2 * k + 1], top: top[k], bottom: bottom[k] }));
  const all = out.flatMap((b) => [b.left, b.right, b.top, b.bottom]);
  const measured = all.filter((v) => v !== null).map((v) => Math.abs(v));
  const missing = all.length - measured.length;
  const maxMeasuredAbsMm = measured.length === 0 ? null : Math.max(...measured);
  return { boxes: out, maxAbsMm: missing > 0 ? null : maxMeasuredAbsMm, maxMeasuredAbsMm, missing };
}

/** Por lado del recorte: true si hay un borde impreso en su franja interior (ver cropBorderIntrusion). */
export interface CropIntrusion { left: boolean; right: boolean; top: boolean; bottom: boolean }

/** Ancho, en mm, de la franja interior de cada lado del recorte donde se busca un borde impreso. */
const INTRUSION_BAND_MM = 1.5;
/** Un borde es una línea oscura en al menos esta fracción del largo del lado: el trazo impreso cruza el recorte entero. */
const INTRUSION_MIN_FRACTION = 0.7;
/** Un punto de la línea es oscuro si supera en esto (oscuridad de 0 a 255) al papel de cada lado. */
const INTRUSION_CONTRAST = 20;
/** El papel de cada lado de la línea se toma entre estas distancias, en mm: pasado el medio trazo y el desenfoque. */
const INTRUSION_PAPER_MM = [0.6, 1.5] as const;
/** Hueco que la línea puede tener sin cortarse, en mm (ruido, tinta despareja). */
const INTRUSION_MAX_GAP_MM = 0.5;
/**
 * Inclinación máxima de la línea respecto del lado, en grados (en pasos de 1°): con la homografía torcida, el borde
 * entra inclinado (hasta ~6° en el recorte del casillero 1 con el QR A detectado girado 6°).
 */
const INTRUSION_MAX_TILT_DEG = 6;

/** Un lado del recorte: `at(n, t)`, la oscuridad a `n` píxeles del lado hacia adentro y a `t` a lo largo del lado. */
interface CropSide { length: number; depth: number; at: (n: number, t: number) => number }

function minAlong(side: CropSide, t: number, from: number, to: number): number | null {
  let min: number | null = null;
  for (let n = Math.max(0, from); n <= Math.min(side.depth - 1, to); n++) {
    const v = side.at(n, t);
    if (min === null || v < min) min = v;
  }
  return min;
}

/**
 * Si el lado tiene una línea casi paralela (hasta INTRUSION_MAX_TILT_DEG) dentro de su franja de INTRUSION_BAND_MM,
 * oscura de forma continua (huecos de hasta INTRUSION_MAX_GAP_MM) en al menos INTRUSION_MIN_FRACTION del largo. Solo
 * cuentan los puntos de la línea que caen en la franja. Un punto es oscuro si supera en INTRUSION_CONTRAST al papel de
 * los dos lados (el más oscuro de los mínimos de cada lado, entre INTRUSION_PAPER_MM): una sombra suave sube los dos
 * a la vez. Pegado al lado, donde no hay papel hacia afuera, se compara solo con el de adentro.
 */
function sideHasBorder(side: CropSide): boolean {
  const band = Math.min(side.depth, Math.round(INTRUSION_BAND_MM * PX_PER_MM));
  const [near, far] = INTRUSION_PAPER_MM.map((mm) => Math.round(mm * PX_PER_MM));
  const dark = Array.from({ length: band }, (_, n) => {
    const row = new Uint8Array(side.length);
    for (let t = 0; t < side.length; t++) {
      const inner = minAlong(side, t, n + near, n + far);
      const outer = n - near >= 0 ? minAlong(side, t, n - far, n - near) : null;
      const paper = Math.max(inner ?? -Infinity, outer ?? -Infinity);
      row[t] = Number.isFinite(paper) && side.at(n, t) - paper >= INTRUSION_CONTRAST ? 1 : 0;
    }
    return row;
  });
  const isDark = (n: number, t: number) => n >= 0 && n < band && dark[n][t] === 1;
  const need = Math.ceil(INTRUSION_MIN_FRACTION * side.length);
  const maxGap = Math.round(INTRUSION_MAX_GAP_MM * PX_PER_MM);
  const mid = (side.length - 1) / 2;
  for (let deg = -INTRUSION_MAX_TILT_DEG; deg <= INTRUSION_MAX_TILT_DEG; deg++) {
    const slope = Math.tan((deg * Math.PI) / 180);
    for (let n0 = 0; n0 < band; n0++) {
      let start = -1;
      let last = -1;
      for (let t = 0; t < side.length; t++) {
        const n = n0 + (t - mid) * slope;
        if (!isDark(Math.floor(n), t) && !isDark(Math.ceil(n), t)) continue;
        if (start < 0 || t - last - 1 > maxGap) start = t;
        last = t;
        if (last - start + 1 >= need) return true;
      }
    }
  }
  return false;
}

/**
 * Testigo independiente de la homografía: qué lados de un recorte de casillero (a PX_PER_MM) tienen un borde impreso
 * adentro, en sus INTRUSION_BAND_MM interiores. Un borde es una línea que cruza al menos el 70 % del largo del lado
 * (ver sideHasBorder); la escritura que toca el lado, no. Mira solo los píxeles del recorte: sirve para comprobar el
 * refinado sin depender de él.
 */
export function cropBorderIntrusion(crop: PixelBuffer): CropIntrusion {
  const dark = darkness(crop);
  const { width: w, height: h } = crop;
  return {
    left: sideHasBorder({ length: h, depth: w, at: (n, t) => dark[t * w + n] }),
    right: sideHasBorder({ length: h, depth: w, at: (n, t) => dark[t * w + (w - 1 - n)] }),
    top: sideHasBorder({ length: w, depth: h, at: (n, t) => dark[n * w + t] }),
    bottom: sideHasBorder({ length: w, depth: h, at: (n, t) => dark[(h - 1 - n) * w + t] }),
  };
}
