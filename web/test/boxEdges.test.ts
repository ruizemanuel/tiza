import { expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, boxRects, qrCorners, solveHomography, type Mat3, type Point, type Rect } from '@tiza/shared';
import { cropBorderIntrusion, measureBoxEdges, type BoxEdges } from '../src/imaging/boxEdges';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { BOX_GRAY, H, INK, PX, STROKE_MM, blankBuffer, blankPhoto, drawBoxes, fillRect, invert, tilted } from './slipPhoto';

const TOLERANCE_MM = 0.2;

function offsets(e: BoxEdges, edge: 'left' | 'right' | 'top' | 'bottom'): (number | null)[] {
  return e.boxes.map((b) => b[edge]);
}

function expectNear(values: (number | null)[], target: number): void {
  for (const v of values) {
    expect(v).not.toBeNull();
    expect(Math.abs(v! - target)).toBeLessThanOrEqual(TOLERANCE_MM);
  }
}

it('casilleros en su lugar: todos los bordes dentro de ±0,2 mm', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const e = measureBoxEdges(photo, H, 5);
  expect(e.boxes).toHaveLength(5);
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) expectNear(offsets(e, edge), 0);
  expect(e.missing).toBe(0);
  expect(e.maxAbsMm).not.toBeNull();
  expect(e.maxAbsMm!).toBeLessThanOrEqual(TOLERANCE_MM);
});

it('casilleros corridos +2 mm en x: izquierdo y derecho cerca de +2, superior e inferior cerca de 0', () => {
  const photo = blankPhoto();
  drawBoxes(photo, 2, 0);
  const e = measureBoxEdges(photo, H, 5);
  expectNear(offsets(e, 'left'), 2);
  expectNear(offsets(e, 'right'), 2);
  expectNear(offsets(e, 'top'), 0);
  expectNear(offsets(e, 'bottom'), 0);
  expect(Math.abs(e.maxAbsMm! - 2)).toBeLessThanOrEqual(TOLERANCE_MM);
});

it('casilleros corridos -1,5 mm en y: superior e inferior cerca de -1,5, con signo', () => {
  const photo = blankPhoto();
  drawBoxes(photo, 0, -1.5);
  const e = measureBoxEdges(photo, H, 5);
  expectNear(offsets(e, 'top'), -1.5);
  expectNear(offsets(e, 'bottom'), -1.5);
  expectNear(offsets(e, 'left'), 0);
  expectNear(offsets(e, 'right'), 0);
});

it('un trazo manuscrito oscuro a 3 mm del borde izquierdo no gana: el borde se sigue midiendo', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  // Más oscuro que el trazo impreso y más largo que el 60 % central del borde: en el promedio pesa más que el borde.
  for (const i of [0, 2]) {
    const b = boxRects(LAYOUT_T1, 5)[i];
    fillRect(photo, { x: b.x + 3 - 0.3, y: b.y + 2, w: 0.6, h: b.h - 4 }, INK);
  }
  const e = measureBoxEdges(photo, H, 5);
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) expectNear(offsets(e, edge), 0);
});

it('un corrimiento que cambia a lo largo de la fila, con escritura a 1 mm del borde derecho', () => {
  // Como en las fotos de la Mac: -3 mm en el casillero 1, que bajan en recta hasta 0 en el borde derecho del 5.
  const drift = (x: number) => (-3 * (176 - x)) / 168;
  const photo = blankPhoto();
  drawBoxes(photo, drift);
  for (const b of boxRects(LAYOUT_T1, 5)) {
    fillRect(photo, { x: b.x + b.w + drift(b.x + b.w) - 1 - 0.25, y: b.y + 5, w: 0.5, h: 12 }, INK);
  }
  const e = measureBoxEdges(photo, H, 5);
  boxRects(LAYOUT_T1, 5).forEach((b, i) => {
    expectNear([e.boxes[i].left], drift(b.x));
    expectNear([e.boxes[i].right], drift(b.x + b.w));
    expectNear([e.boxes[i].top, e.boxes[i].bottom], 0);
  });
  expect(Math.abs(e.maxAbsMm! - 3)).toBeLessThanOrEqual(TOLERANCE_MM);
});

it('un papel combado: el corrimiento hace una curva, con escritura a 1 mm del borde derecho', () => {
  // -0,4 mm en las puntas de la fila y -1 mm en el medio.
  const bow = (x: number) => 0.6 * ((x - 92) / 84) ** 2 - 1;
  const photo = blankPhoto();
  drawBoxes(photo, bow);
  for (const b of boxRects(LAYOUT_T1, 5)) {
    fillRect(photo, { x: b.x + b.w + bow(b.x + b.w) - 1 - 0.25, y: b.y + 5, w: 0.5, h: 12 }, INK);
  }
  const e = measureBoxEdges(photo, H, 5);
  boxRects(LAYOUT_T1, 5).forEach((b, i) => {
    expectNear([e.boxes[i].left], bow(b.x));
    expectNear([e.boxes[i].right], bow(b.x + b.w));
  });
});

it('sin trazo: null en cada borde y maxAbsMm null', () => {
  const e = measureBoxEdges(blankPhoto(), H, 5);
  expect(e.boxes).toEqual(Array.from({ length: 5 }, () => ({ left: null, right: null, top: null, bottom: null })));
  expect(e.missing).toBe(20);
  expect(e.maxAbsMm).toBeNull();
});

it('un casillero sin trazo: null solo en ese casillero, sin tomar el borde del vecino', () => {
  const photo = blankPhoto();
  drawBoxes(photo, 0, 0, [2]);
  const e = measureBoxEdges(photo, H, 5);
  expect(e.boxes[2]).toEqual({ left: null, right: null, top: null, bottom: null });
  const others = e.boxes.filter((_, i) => i !== 2);
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) expectNear(others.map((b) => b[edge]), 0);
  expect(e.missing).toBe(4);
  expect(e.maxAbsMm).toBeNull();
});

it('mide con 3 casilleros y con la homografía corrida 1 mm', () => {
  // La homografía lleva el mm x de la tira al píxel 10x + 10: lo dibujado en x queda en x - 1.
  const photo = blankPhoto();
  drawBoxes(photo);
  const shifted: Mat3 = [PX, 0, PX, 0, PX, 0, 0, 0, 1];
  const e = measureBoxEdges(photo, shifted, 3);
  expect(e.boxes).toHaveLength(3);
  expectNear(offsets(e, 'left'), -1);
  expectNear(offsets(e, 'right'), -1);
  expectNear(offsets(e, 'top'), 0);
});

// --- Homografías equivocadas, como las que salen de un QR detectado inclinado (probes de la revisión, ronda 1). ---

const EDGES = ['left', 'right', 'top', 'bottom'] as const;
const W = LAYOUT_T1.slip.w * PX;
const HH = LAYOUT_T1.slip.h * PX;
/** La misma tira fotografiada cabeza abajo. */
const DOWN: Mat3 = [-PX, 0, W, 0, -PX, HH, 0, 0, 1];

/** Dónde cae, en la tira enderezada con `h`, el punto medio de cada borde impreso, menos su lugar en el diseño. */
function truthOffsets(h: Mat3, truth: Mat3) {
  const at = (q: Point) => {
    const r = applyHomography(invert(h), applyHomography(truth, q));
    return { dx: r.x - q.x, dy: r.y - q.y };
  };
  return boxRects(LAYOUT_T1, 5).map((b) => ({
    left: at({ x: b.x, y: b.y + b.h / 2 }).dx,
    right: at({ x: b.x + b.w, y: b.y + b.h / 2 }).dx,
    top: at({ x: b.x + b.w / 2, y: b.y }).dy,
    bottom: at({ x: b.x + b.w / 2, y: b.y + b.h }).dy,
  }));
}

/**
 * Cada borde medido está a no más de ±0,2 mm de la verdad (nunca a ~2 mm, el borde del vecino), y cada borde cuya
 * verdad cae holgadamente dentro de la búsqueda de ±6 mm (|verdad| ≤ 5,5) se mide.
 */
function expectTruthOrNull(e: BoxEdges, truth: ReturnType<typeof truthOffsets>): void {
  truth.forEach((t, k) => {
    for (const edge of EDGES) {
      const m = e.boxes[k][edge];
      const where = `casillero ${k + 1} ${edge}: medido ${m}, verdad ${t[edge].toFixed(2)}`;
      if (m !== null) expect(Math.abs(m - t[edge]), where).toBeLessThanOrEqual(TOLERANCE_MM);
      if (Math.abs(t[edge]) <= 5.5) expect(m, where).not.toBeNull();
    }
  });
}

it('corrimientos uniformes de 4,2, 5 y -4,5 mm: se miden, sin tomar el borde del vecino', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  for (const dx of [4.2, 5, -4.5]) {
    const h: Mat3 = [PX, 0, -dx * PX, 0, PX, 0, 0, 0, 1]; // lo dibujado en x queda en x + dx
    const e = measureBoxEdges(photo, h, 5);
    expectNear(offsets(e, 'left'), dx);
    expectNear(offsets(e, 'right'), dx);
    expectNear(offsets(e, 'top'), 0);
    expectNear(offsets(e, 'bottom'), 0);
  }
});

it('QR A inclinado 6° y -7°: cada borde, su verdad o null; nunca el borde del vecino', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  for (const deg of [6, -7]) {
    const h = tilted(H, 'A', deg);
    expectTruthOrNull(measureBoxEdges(photo, h, 5), truthOffsets(h, H));
  }
});

it('QR B inclinado 4°: el superior y el inferior se ajustan por separado', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const h = tilted(H, 'B', 4);
  const truth = truthOffsets(h, H);
  expect(truth[0].bottom - truth[0].top).toBeGreaterThan(0.9); // el inferior del casillero 1 se corre ~1 mm más
  expectTruthOrNull(measureBoxEdges(photo, h, 5), truth);
});

it('foto cabeza abajo: exacta y con el QR A inclinado 2°', () => {
  const up = blankPhoto();
  drawBoxes(up);
  const n = up.width * up.height;
  const down = { width: up.width, height: up.height, data: new Uint8ClampedArray(up.data.length) };
  for (let i = 0; i < n; i++) down.data.set(up.data.subarray(i * 4, i * 4 + 4), (n - 1 - i) * 4);
  const exact = measureBoxEdges(down, DOWN, 5);
  for (const edge of EDGES) expectNear(offsets(exact, edge), 0);
  const h = tilted(DOWN, 'A', 2);
  expectTruthOrNull(measureBoxEdges(down, h, 5), truthOffsets(h, DOWN));
});

// --- Ronda 2 de la revisión: más allá de 6 mm con escritura cerca de los bordes, y la línea de corte. ---

/** La línea de corte punteada bajo la tira (slipSvg: gris, 0,2 mm, guiones de 1 mm cada 2,5 mm), a 8 mm del borde inferior. */
function drawCutLine(buf: PixelBuffer): void {
  for (let x = 0; x < LAYOUT_T1.slip.w; x += 2.5) fillRect(buf, { x, y: LAYOUT_T1.slip.h - 0.1, w: 1, h: 0.2 }, BOX_GRAY);
}

/** La homografía que resuelve matchSlip con el QR A girado `degA` y el QR B girado `degB`, y su residuo en mm. */
function tiltedBoth(degA: number, degB: number): { h: Mat3; residualMm: number } {
  const rot = (q: Point, deg: number) => (p: Point) => {
    const t = (deg * Math.PI) / 180;
    const c = { x: q.x + LAYOUT_T1.qrSize / 2, y: q.y + LAYOUT_T1.qrSize / 2 };
    return { x: c.x + (p.x - c.x) * Math.cos(t) - (p.y - c.y) * Math.sin(t), y: c.y + (p.x - c.x) * Math.sin(t) + (p.y - c.y) * Math.cos(t) };
  };
  const pairs = [
    ...qrCorners(LAYOUT_T1, 'A').map((from) => ({ from, to: applyHomography(H, rot(LAYOUT_T1.qrA, degA)(from)) })),
    ...qrCorners(LAYOUT_T1, 'B').map((from) => ({ from, to: applyHomography(H, rot(LAYOUT_T1.qrB, degB)(from)) })),
  ];
  const h = solveHomography(pairs);
  let r = 0;
  for (const { from, to } of pairs) {
    const q = applyHomography(h, from);
    r = Math.max(r, Math.hypot(q.x - to.x, q.y - to.y));
  }
  return { h, residualMm: r / PX };
}

it('prueba 50 de la revisión: el casillero 1 más allá de 6 mm, con escritura; cada borde, su verdad o null', () => {
  // Mismo generador y mismo orden de sorteo que la prueba 4 de la revisión (sección D, escritura a 1,2 mm de los
  // bordes): se repiten los sorteos de las pruebas 0 a 49 sin pintar y se pinta la 50.
  let seed = 12345;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const margin = 1.2;
  const boxes = boxRects(LAYOUT_T1, 5);
  let photo: PixelBuffer | null = null;
  let h: Mat3 | null = null;
  let degs: [number, number] = [0, 0];
  for (let t = 0; t <= 50; t++) {
    const degA = between(-6.5, 6.5);
    const degB = between(-5, 5);
    const fit = tiltedBoth(degA, degB);
    if (fit.residualMm > 1.5) continue;
    const strokes: Rect[] = [];
    for (const b of boxes) {
      const n = 4 + Math.floor(rnd() * 9);
      for (let k = 0; k < n; k++) {
        const len = between(2, 9);
        const thick = between(0.4, 0.9);
        if (rnd() < 0.5) strokes.push({ x: between(b.x + margin, b.x + b.w - margin - thick), y: between(b.y + margin, b.y + b.h - margin - len), w: thick, h: len });
        else strokes.push({ x: between(b.x + margin, b.x + b.w - margin - len), y: between(b.y + margin, b.y + b.h - margin - thick), w: len, h: thick });
      }
    }
    if (t === 50) {
      const p = blankPhoto(110);
      drawBoxes(p);
      drawCutLine(p);
      for (const r of strokes) fillRect(p, r, INK);
      photo = p;
      h = fit.h;
      degs = [degA, degB];
    }
  }
  expect(degs.map((d) => +d.toFixed(2))).toEqual([-5.68, -0.87]);
  const truth = truthOffsets(h!, H);
  expect(truth[0].left).toBeLessThan(-6); // el borde izquierdo del casillero 1 queda fuera de la búsqueda
  const e = measureBoxEdges(photo!, h!, 5);
  truth.forEach((t, k) => {
    for (const edge of EDGES) {
      const m = e.boxes[k][edge];
      if (m !== null) expect(Math.abs(m - t[edge]), `casillero ${k + 1} ${edge}: medido ${m}, verdad ${t[edge].toFixed(2)}`).toBeLessThanOrEqual(0.25);
    }
  });
  expect(e.boxes[0].left).toBeNull();
  // Lo que no es ambiguo se sigue midiendo: los casilleros 3 a 5.
  for (const k of [2, 3, 4]) for (const edge of EDGES) expect(e.boxes[k][edge], `casillero ${k + 1} ${edge}`).not.toBeNull();
});

it('la línea de corte no se toma por el borde inferior con los casilleros 3 mm más arriba', () => {
  const photo = blankPhoto(110);
  drawBoxes(photo);
  drawCutLine(photo);
  const e = measureBoxEdges(photo, [PX, 0, 0, 0, PX, 3 * PX, 0, 0, 1], 5); // lo dibujado en y queda en y - 3
  for (const b of e.boxes) {
    // La línea de corte quedaría en +5: ambigua con el borde, null. Nunca la línea de corte.
    if (b.bottom !== null) expect(Math.abs(b.bottom + 3)).toBeLessThanOrEqual(TOLERANCE_MM);
  }
  expectNear(offsets(e, 'top'), -3);
  expectNear(offsets(e, 'left'), 0);
  expectNear(offsets(e, 'right'), 0);
});

it('un trazo corto a 2 mm adentro de un borde no hace par con él: el borde se sigue midiendo', () => {
  // 6 mm de largo: no cruza todo el tramo promediado, así que no es candidato a borde.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[2];
  fillRect(photo, { x: b.x + 2 - 0.25, y: b.y + 8, w: 0.5, h: 6 }, INK);
  const e = measureBoxEdges(photo, H, 5);
  for (const edge of EDGES) expectNear(offsets(e, edge), 0);
});

it('un trazo largo a 2 mm adentro de un borde hace dos pares con un trazo en común: esos bordes, null, nunca el trazo', () => {
  // 18 mm de largo: cruza el tramo como un borde. (borde del 2, borde del 3) y (borde del 3, trazo) son pares.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[2];
  fillRect(photo, { x: b.x + 2 - 0.25, y: b.y + 2, w: 0.5, h: 18 }, INK);
  const e = measureBoxEdges(photo, H, 5);
  expect(e.boxes[1].right).toBeNull();
  expect(e.boxes[2].left).toBeNull();
  // Los otros ocho bordes verticales se miden.
  const others = e.boxes.flatMap((x, k) => [...(k === 2 ? [] : [x.left]), ...(k === 1 ? [] : [x.right])]);
  expect(others).toHaveLength(8);
  expectNear(others, 0);
});

it('una sombra sobre la mitad de abajo de la fila: los bordes verticales se siguen midiendo, a no más de 0,15 mm', () => {
  // Desde el medio del alto de los casilleros hacia abajo, la foto queda al 40 % de su brillo. En la sombra el trazo
  // sobresale del papel unos 38 niveles, y fuera de ella unos 94: medido en niveles, las franjas de abajo no llegan al
  // 60 % del promedio; medido en proporción al papel, sobresale lo mismo en las dos.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[0];
  for (let y = Math.round((b.y + b.h / 2) * PX); y < photo.height; y++) {
    for (let x = 0; x < photo.width; x++) {
      const o = (y * photo.width + x) * 4;
      for (let c = 0; c < 3; c++) photo.data[o + c] = Math.round(photo.data[o + c] * 0.4);
    }
  }
  const e = measureBoxEdges(photo, H, 5);
  for (const edge of ['left', 'right'] as const) {
    for (const v of offsets(e, edge)) {
      expect(v).not.toBeNull();
      expect(Math.abs(v!)).toBeLessThanOrEqual(0.15);
    }
  }
});

// --- cropBorderIntrusion: recortes sintéticos de 29 x 19 mm (un casillero de T1 menos cropInset por lado), 10 px por mm. ---

const CROP_W = LAYOUT_T1.box.w - 2 * LAYOUT_T1.cropInset;
const CROP_H = LAYOUT_T1.box.h - 2 * LAYOUT_T1.cropInset;
const NO_INTRUSION = { left: false, right: false, top: false, bottom: false };
const half = STROKE_MM / 2;

/** Un borde gris de 0,4 mm, inclinado `deg` grados, que pasa por (x, y) en el medio del recorte: escalones de 0,1 mm. */
function tiltedBorder(buf: PixelBuffer, vertical: boolean, at: number, deg: number): void {
  const slope = Math.tan((deg * Math.PI) / 180);
  const length = vertical ? CROP_H : CROP_W;
  for (let t = 0; t < length; t += 0.1) {
    const n = at + (t - length / 2) * slope;
    fillRect(buf, vertical ? { x: n - half, y: t, w: STROKE_MM, h: 0.1 } : { x: t, y: n - half, w: 0.1, h: STROKE_MM }, BOX_GRAY);
  }
}

it('cropBorderIntrusion: un recorte limpio no tiene borde en ningún lado', () => {
  expect(cropBorderIntrusion(blankBuffer(CROP_W, CROP_H))).toEqual(NO_INTRUSION);
});

it.each([
  ['left', { x: 0.8 - half, y: -1, w: STROKE_MM, h: CROP_H + 2 }],
  ['right', { x: CROP_W - 0.5 - half, y: -1, w: STROKE_MM, h: CROP_H + 2 }],
  ['top', { x: -1, y: 1.2 - half, w: CROP_W + 2, h: STROKE_MM }],
  ['bottom', { x: -1, y: CROP_H - 0.1 - half, w: CROP_W + 2, h: STROKE_MM }],
] as const)('cropBorderIntrusion: un borde gris de 0,4 mm adentro, del lado %s, marca solo ese lado', (side, rect) => {
  const crop = blankBuffer(CROP_W, CROP_H);
  fillRect(crop, rect, BOX_GRAY);
  expect(cropBorderIntrusion(crop)).toEqual({ ...NO_INTRUSION, [side]: true });
});

it('cropBorderIntrusion: un borde que entra inclinado, como con la homografía torcida', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  tiltedBorder(crop, true, CROP_W - 0.7, 5); // de 1,5 a -0,1 mm del lado derecho
  tiltedBorder(crop, false, 0.8, -2);
  expect(cropBorderIntrusion(crop)).toEqual({ ...NO_INTRUSION, right: true, top: true });
});

it('cropBorderIntrusion: un borde fuera de los 1,5 mm interiores no cuenta', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  fillRect(crop, { x: 2.5 - half, y: -1, w: STROKE_MM, h: CROP_H + 2 }, BOX_GRAY);
  fillRect(crop, { x: -1, y: CROP_H - 1.8 - half, w: CROP_W + 2, h: STROKE_MM }, BOX_GRAY); // a 1,8 mm del inferior
  expect(cropBorderIntrusion(crop)).toEqual(NO_INTRUSION);
});

it('cropBorderIntrusion: la escritura que toca los lados no es un borde', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  fillRect(crop, { x: 0, y: 9, w: 6, h: 0.6 }, INK); // cruza el lado izquierdo
  fillRect(crop, { x: 0.3, y: 2, w: 0.6, h: 12 }, INK); // corre 12 mm pegado al lado izquierdo: menos del 70 %
  fillRect(crop, { x: 15, y: 0, w: 0.6, h: 7 }, INK); // baja desde el lado superior
  fillRect(crop, { x: 4, y: CROP_H - 0.8, w: 18, h: 0.6 }, INK); // 18 de 29 mm pegado al inferior: menos del 70 %
  fillRect(crop, { x: CROP_W - 3, y: 5, w: 3, h: 0.6 }, INK); // toca el lado derecho
  expect(cropBorderIntrusion(crop)).toEqual(NO_INTRUSION);
});

it('cropBorderIntrusion: una sombra suave sobre un lado no es un borde', () => {
  const crop = blankBuffer(CROP_W, CROP_H);
  // Hasta 60 niveles más oscuro en el lado izquierdo, y se aclara de a poco en 8 mm.
  for (let y = 0; y < crop.height; y++) {
    for (let x = 0; x < crop.width; x++) {
      const k = Math.max(0, 1 - x / (8 * PX)) * 60;
      const o = (y * crop.width + x) * 4;
      for (let c = 0; c < 3; c++) crop.data[o + c] -= k;
    }
  }
  expect(cropBorderIntrusion(crop)).toEqual(NO_INTRUSION);
});
