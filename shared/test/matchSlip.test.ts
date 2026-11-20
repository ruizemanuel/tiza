// shared/test/matchSlip.test.ts
import { expect, it } from 'vitest';
import {
  LAYOUT_T1,
  MAX_RESIDUAL_MM,
  applyHomography,
  matchSlip,
  qrCorners,
  solveHomography,
  type Mat3,
  type Point,
  type QrDetection,
} from '../src/index';

const truth: Mat3 = [14, 0, 100, 0, 14, 200, 0, 0, 1];
const det = (text: string, corner: 'A' | 'B') =>
  ({ text, corners: qrCorners(LAYOUT_T1, corner).map((p) => applyHomography(truth, p)) });
const a17 = det('T1:TEST0001:17:A', 'A');
const b17 = det('T1:TEST0001:17:B', 'B');
const b17ThreeCorners = { ...b17, corners: b17.corners.slice(0, 3) };
const a17NaN = { ...a17, corners: [{ x: NaN, y: a17.corners[0].y }, ...a17.corners.slice(1)] };
// Esquinas en otro orden: rotate(d, 1) da [TR, BR, BL, TL]; rotate(d, 2), [BR, BL, TL, TR].
const rotate = (d: typeof a17, k: number) => ({ ...d, corners: d.corners.map((_, i) => d.corners[(i + k) % 4]) });
const collapse = (d: typeof a17) => ({ ...d, corners: d.corners.map(() => ({ x: 500, y: 500 })) });
// Un arreglo de 4 esquinas con huecos, que `every` saltea: solo están las de `keep`.
const holes = (d: typeof a17, keep: number[]) => {
  const corners: typeof a17.corners = new Array(4);
  for (const i of keep) corners[i] = d.corners[i];
  return { ...d, corners };
};
// El mismo ruido de 'tolera un píxel de ruido en las esquinas' (homography.test.ts), A y después B.
const noise = [0.8, -0.6, 0.3, -0.9, 0.5, 0.7, -0.4, 0.2];
const noisy = (d: typeof a17, first: number) =>
  ({ ...d, corners: d.corners.map((p, i) => ({ x: p.x + noise[first + i], y: p.y - noise[first + i] })) });

it('acepta una tira con sus dos QR', () => {
  const r = matchSlip(LAYOUT_T1, [det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:17:B', 'B')]);
  expect(r.ok && r.slip.seat).toBe(17);
  expect(r.ok && applyHomography(r.slip.slipToImage, { x: 0, y: 0 })).toEqual({ x: expect.closeTo(100, 6), y: expect.closeTo(200, 6) });
});
it.each([
  ['no_qr', []],
  ['bad_payload', [det('https://example.com', 'A')]],
  ['one_qr', [det('T1:TEST0001:17:A', 'A')]],
  ['one_qr', [det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:17:A', 'A')]],
  ['multiple_slips', [det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:18:B', 'B')]],
  ['multiple_slips', [det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:17:B', 'B'), det('T1:TEST0001:18:A', 'A')]],
  ['multiple_slips', [det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:17:B', 'B')]],
  ['bad_geometry', [a17, b17ThreeCorners]],
  ['bad_geometry', [a17NaN, b17]],
  ['bad_geometry', [a17, rotate(b17, 1)]],
  ['bad_geometry', [rotate(a17, 2), rotate(b17, 2)]],
  ['bad_geometry', [collapse(a17), collapse(b17)]],
  ['bad_geometry', [collapse(a17), b17]],
  ['bad_geometry', [a17, { text: b17.text }]],
  ['bad_geometry', [{ ...a17, corners: [null, ...a17.corners.slice(1)] }, b17]],
  ['bad_geometry', [holes(a17, []), b17]],
  ['bad_geometry', [a17, holes(b17, [0, 2, 3])]],
])('rechaza con %s', (reason, detections) => {
  expect(matchSlip(LAYOUT_T1, detections as never)).toEqual({ ok: false, reason });
});
it('ignora un QR ajeno si la tira tiene sus dos QR', () => {
  const r = matchSlip(LAYOUT_T1, [det('https://example.com', 'A'), det('T1:TEST0001:17:A', 'A'), det('T1:TEST0001:17:B', 'B')]);
  expect(r.ok && r.slip.seat).toBe(17);
});
it('con detecciones exactas el residuo es casi cero', () => {
  const r = matchSlip(LAYOUT_T1, [a17, b17]);
  expect(r.ok && r.slip.residualPx).toBeLessThan(1e-6);
});
it('acepta un píxel de ruido en las esquinas', () => {
  const r = matchSlip(LAYOUT_T1, [noisy(a17, 0), noisy(b17, 4)]);
  expect(r.ok).toBe(true);
  expect(r.ok && r.slip.residualPx).toBeLessThan(3);
});
it('endereza la foto cabeza abajo a la misma tira', () => {
  const rot180: Mat3 = [-14, 0, 3060, 0, -14, 1500, 0, 0, 1];
  const flipped = (text: string, corner: 'A' | 'B') =>
    ({ text, corners: qrCorners(LAYOUT_T1, corner).map((p) => applyHomography(rot180, p)) });
  const r = matchSlip(LAYOUT_T1, [flipped('T1:TEST0001:17:B', 'B'), flipped('T1:TEST0001:17:A', 'A')]);
  expect(r.ok && [r.slip.ticketId, r.slip.seat]).toEqual(['TEST0001', 17]);
  expect(r.ok && applyHomography(r.slip.slipToImage, { x: 8, y: 69 })).toEqual({ x: expect.closeTo(2948, 6), y: expect.closeTo(534, 6) });
});
it('el tope del residuo es cropInset: con más, el recorte pisa el borde impreso', () => {
  expect(MAX_RESIDUAL_MM).toBe(LAYOUT_T1.cropInset);
});

/** La escala de la foto como la mide matchSlip, en píxeles por mm: los 8 lados detectados de los dos QR. */
function scaleOf(a: QrDetection, b: QrDetection): number {
  const perimeter = (c: Point[]) => {
    let s = 0;
    for (let i = 0; i < 4; i++) s += Math.hypot(c[(i + 1) % 4].x - c[i].x, c[(i + 1) % 4].y - c[i].y);
    return s;
  };
  return (perimeter(a.corners) + perimeter(b.corners)) / (8 * LAYOUT_T1.qrSize);
}

/** Lo que compara matchSlip con el tope: el mayor residuo de las 8 esquinas, en píxeles, dividido por la escala. */
function residualMm(a: QrDetection, b: QrDetection): number {
  const pairs = [
    ...qrCorners(LAYOUT_T1, 'A').map((from, i) => ({ from, to: a.corners[i] })),
    ...qrCorners(LAYOUT_T1, 'B').map((from, i) => ({ from, to: b.corners[i] })),
  ];
  const h = solveHomography(pairs);
  let residualPx = 0;
  for (const { from, to } of pairs) {
    const p = applyHomography(h, from);
    residualPx = Math.max(residualPx, Math.hypot(p.x - to.x, p.y - to.y));
  }
  return residualPx / scaleOf(a, b);
}

/** El QR B con su esquina BR corrida `d` píxeles hacia afuera, en diagonal. */
const pushedB = (d: number): QrDetection =>
  ({ ...b17, corners: b17.corners.map((p, i) => (i === 2 ? { x: p.x + d / Math.SQRT2, y: p.y + d / Math.SQRT2 } : p)) });

/** Bisección sobre el corrimiento de la esquina BR de B hasta que el residuo quede a 0,01 mm de `target`. */
function bisectB(target: number): QrDetection {
  let lo = 0;
  let hi = 14 * 10; // 10 mm a la escala de la foto
  expect(residualMm(a17, pushedB(hi))).toBeGreaterThan(target);
  for (;;) {
    const mid = (lo + hi) / 2;
    const r = residualMm(a17, pushedB(mid));
    if (Math.abs(r - target) <= 0.01) return pushedB(mid);
    if (r < target) lo = mid;
    else hi = mid;
  }
}

it.each([
  [1.49, 'se acepta', true],
  [1.51, 'se rechaza con bad_geometry', false],
])('con el residuo a %s mm de la tira, %s', (target, _, accepted) => {
  const b = bisectB(target);
  const r = residualMm(a17, b);
  expect(Math.abs(r - target)).toBeLessThanOrEqual(0.01);
  // Del lado del tope que corresponde, aunque la bisección pare a 0,01 mm del objetivo.
  if (accepted) expect(r).toBeLessThanOrEqual(MAX_RESIDUAL_MM);
  else expect(r).toBeGreaterThan(MAX_RESIDUAL_MM);
  const m = matchSlip(LAYOUT_T1, [a17, b]);
  if (accepted) {
    expect(m.ok).toBe(true);
    // residualMm mide lo mismo que matchSlip: su residuo, dividido por la escala.
    expect(m.ok && m.slip.residualPx / scaleOf(a17, b)).toBeCloseTo(r, 9);
  } else {
    expect(m).toEqual({ ok: false, reason: 'bad_geometry' });
  }
});

it('devuelve los 8 pares que ajustó: las esquinas del diseño de A y de B contra las detectadas', () => {
  const noisyA = noisy(a17, 0);
  const noisyB = noisy(b17, 4);
  const r = matchSlip(LAYOUT_T1, [noisyB, det('https://example.com', 'A'), noisyA]);
  expect(r.ok && r.slip.correspondences).toEqual([
    ...qrCorners(LAYOUT_T1, 'A').map((from, i) => ({ from, to: noisyA.corners[i] })),
    ...qrCorners(LAYOUT_T1, 'B').map((from, i) => ({ from, to: noisyB.corners[i] })),
  ]);
});
