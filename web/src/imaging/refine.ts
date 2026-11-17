import { LAYOUT_T1, applyHomography, boxRects, solveHomography, type Correspondence, type Mat3, type Point } from '@tiza/shared';
import { measureBoxEdges, type BoxEdges } from './boxEdges';
import type { PixelBuffer } from './pixelBuffer';

/** Para que el ajuste no extrapole: al menos tantos vértices, en al menos tantos casilleros. */
const MIN_VERTICES = 8;
const MIN_BOXES = 3;
/**
 * En la segunda pasada se rechaza un vértice cuyo residuo pasa de max(REJECT_FLOOR_MM, REJECT_FACTOR × la mediana de
 * los residuos), y se vuelve a ajustar una vez sin él: la escritura pegada a un borde puede correr su medición hasta
 * ~0,6 mm. En la primera pasada no se rechaza: los residuos son sobre todo del enderezado torcido (el desplazamiento
 * de un borde se mide en su punto medio y se lleva al vértice), no de mediciones falsas. En las pruebas con el QR A
 * girado hasta 6°, los vértices buenos quedan en hasta 0,37 mm en la segunda pasada (los del casillero 1: el
 * cizallamiento que los bordes no ven) y los de un borde corrido 0,5 mm por la escritura, entre 0,34 y 0,52 mm.
 */
const REJECT_FLOOR_MM = 0.4;
const REJECT_FACTOR = 3;

/**
 * Por qué no se refinó: menos de MIN_VERTICES vértices, vértices en menos de MIN_BOXES casilleros, ninguno en los dos
 * primeros casilleros o ninguno en los dos últimos (con 5 casilleros: el 1 o el 2, y el 4 o el 5), o un ajuste sin
 * solución.
 */
export type RefineFailure = 'too_few_vertices' | 'too_few_boxes' | 'no_first_boxes' | 'no_last_boxes' | 'degenerate';

/**
 * Refinada: `slipToImage`, la homografía nueva; `residualMm`, el RMS en mm de la tira de los vértices usados después
 * del ajuste final; `boxesUsed`, los casilleros (desde 1) con algún vértice usado; `vertices`, los vértices usados;
 * `rejected`, los que se rechazaron en la segunda pasada.
 * Sin refinar: el motivo, la pasada en que faltaron vértices y lo que había en esa pasada.
 */
export type Refinement =
  | { refined: true; slipToImage: Mat3; residualMm: number; boxesUsed: number[]; vertices: number; rejected: number }
  | { refined: false; reason: RefineFailure; pass: 1 | 2; vertices: number; boxesUsed: number[] };

/** Un vértice de casillero: su lugar en LAYOUT_T1 (mm) y dónde está en la foto (píxeles), con su casillero desde 1. */
interface Vertex extends Correspondence { box: number }

function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det];
}

/** Distancia en mm de la tira entre el lugar del vértice en el diseño y donde `slipToImage` lleva su punto de la foto. */
function residualsMm(slipToImage: Mat3, vs: Vertex[]): number[] {
  const back = invert(slipToImage);
  return vs.map((v) => {
    const p: Point = applyHomography(back, v.to);
    return Math.hypot(p.x - v.from.x, p.y - v.from.y);
  });
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Los vértices de casillero con sus dos bordes medidos: en mm de la tira enderezada con `slipToImage`, cada uno corrido
 * según el desplazamiento medido de sus dos bordes, y llevado a la foto con `slipToImage`.
 */
function measuredVertices(edges: BoxEdges, slipToImage: Mat3, boxCount: number): Vertex[] {
  return boxRects(LAYOUT_T1, boxCount).flatMap((b, k) => {
    const e = edges.boxes[k];
    const corners: [number, number, number | null, number | null][] = [
      [b.x, b.y, e.left, e.top],
      [b.x + b.w, b.y, e.right, e.top],
      [b.x + b.w, b.y + b.h, e.right, e.bottom],
      [b.x, b.y + b.h, e.left, e.bottom],
    ];
    return corners.flatMap(([x, y, dx, dy]) =>
      dx === null || dy === null ? [] : [{ box: k + 1, from: { x, y }, to: applyHomography(slipToImage, { x: x + dx, y: y + dy }) }]);
  });
}

function boxesOf(vs: Vertex[]): number[] {
  return [...new Set(vs.map((v) => v.box))].sort((a, b) => a - b);
}

/** Por qué estos vértices no alcanzan para refinar, o null si alcanzan. */
function shortfall(vs: Vertex[], boxCount: number): RefineFailure | null {
  const boxes = boxesOf(vs);
  if (vs.length < MIN_VERTICES) return 'too_few_vertices';
  if (boxes.length < MIN_BOXES) return 'too_few_boxes';
  if (!boxes.some((b) => b <= 2)) return 'no_first_boxes';
  if (!boxes.some((b) => b >= boxCount - 1)) return 'no_last_boxes';
  return null;
}

/** El mismo ajuste de matchSlip (solveHomography); null si no tiene solución. */
function fit(vs: Vertex[], qr: Correspondence[]): Mat3 | null {
  try {
    return solveHomography([...vs.map(({ from, to }) => ({ from, to })), ...qr]);
  } catch {
    return null;
  }
}

type Pass =
  | { ok: true; slipToImage: Mat3; used: Vertex[]; rejected: number }
  | { ok: false; reason: RefineFailure; vertices: Vertex[] };

/** Mide los bordes con `slipToImage` y ajusta con los vértices y las esquinas de los QR; con `reject`, una vuelta de rechazo. */
function runPass(photo: PixelBuffer, slipToImage: Mat3, boxCount: number, qr: Correspondence[], reject: boolean): Pass {
  const vs = measuredVertices(measureBoxEdges(photo, slipToImage, boxCount), slipToImage, boxCount);
  const short = shortfall(vs, boxCount);
  if (short) return { ok: false, reason: short, vertices: vs };
  const all = fit(vs, qr);
  if (!all) return { ok: false, reason: 'degenerate', vertices: vs };
  if (!reject) return { ok: true, slipToImage: all, used: vs, rejected: 0 };

  const res = residualsMm(all, vs);
  const limit = Math.max(REJECT_FLOOR_MM, REJECT_FACTOR * median(res));
  const kept = vs.filter((_, i) => res[i] <= limit);
  if (kept.length === vs.length) return { ok: true, slipToImage: all, used: vs, rejected: 0 };
  const keptShort = shortfall(kept, boxCount);
  if (keptShort) return { ok: false, reason: keptShort, vertices: kept };
  const again = fit(kept, qr);
  if (!again) return { ok: false, reason: 'degenerate', vertices: kept };
  return { ok: true, slipToImage: again, used: kept, rejected: vs.length - kept.length };
}

/**
 * Refina la homografía de los QR (`slipToImage`, mm de la tira → píxeles de la foto) con los vértices de los casilleros
 * impresos que mide `measureBoxEdges`.
 * 1. Mide los bordes con `slipToImage`. Toma cada vértice cuyos dos bordes estén medidos (no hace falta el casillero
 *    entero), en mm de la tira y corrido según lo medido, y lo lleva a la foto con `slipToImage`.
 * 2. Ajusta, con el mismo método de matchSlip, esos vértices contra su lugar en LAYOUT_T1 más las 8 esquinas de los QR
 *    (`qrCorrespondences`). Las esquinas de los QR son las únicas que fijan el cizallamiento a lo ancho de la fila: el
 *    desplazamiento de un borde se mide promediado en su tramo central, así que un borde vertical inclinado da lo
 *    mismo que uno derecho.
 * 3. Segunda pasada: mide con la homografía nueva, ajusta, rechaza los vértices con residuo grande (REJECT_FLOOR_MM,
 *    REJECT_FACTOR) y vuelve a ajustar sin ellos.
 * En cada pasada exige MIN_VERTICES vértices en MIN_BOXES casilleros, con alguno en los dos primeros y alguno en los
 * dos últimos; si no, devuelve `refined: false` con el motivo, y la homografía que vale es la de los QR.
 */
export function refineFromBoxEdges(
  photo: PixelBuffer,
  slipToImage: Mat3,
  boxCount: number,
  qrCorrespondences: Correspondence[],
): Refinement {
  const first = runPass(photo, slipToImage, boxCount, qrCorrespondences, false);
  if (!first.ok) return { refined: false, reason: first.reason, pass: 1, vertices: first.vertices.length, boxesUsed: boxesOf(first.vertices) };
  const second = runPass(photo, first.slipToImage, boxCount, qrCorrespondences, true);
  if (!second.ok) return { refined: false, reason: second.reason, pass: 2, vertices: second.vertices.length, boxesUsed: boxesOf(second.vertices) };
  const res = residualsMm(second.slipToImage, second.used);
  return {
    refined: true,
    slipToImage: second.slipToImage,
    residualMm: Math.sqrt(res.reduce((s, r) => s + r * r, 0) / res.length),
    boxesUsed: boxesOf(second.used),
    vertices: second.used.length,
    rejected: second.rejected,
  };
}
