import { expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, boxRects, qrCorners, solveHomography, type Mat3, type Point, type Rect } from '@tiza/shared';
import { measureBoxEdges, type BoxEdges } from '../src/imaging/boxEdges';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';

type RGB = [number, number, number];

// Homografía identidad a 10 px por mm: el píxel (i, j) de la foto cubre [i, i + 1) x [j, j + 1) décimas de mm.
const PX = 10;
const H: Mat3 = [PX, 0, 0, 0, PX, 0, 0, 0, 1];
const BACKGROUND: RGB = [246, 244, 238];
const BOX_GRAY: RGB = [0x8a, 0x98, 0xa8]; // el trazo de slipSvg
const INK: RGB = [35, 40, 70]; // lapicera oscura, más oscura que el trazo impreso
const STROKE_MM = 0.4;
const TOLERANCE_MM = 0.2;

/** Foto de la tira entera, 210 x 99 mm a 10 px por mm, de fondo claro. */
function blankPhoto(): PixelBuffer {
  const width = LAYOUT_T1.slip.w * PX;
  const height = LAYOUT_T1.slip.h * PX;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let o = 0; o < data.length; o += 4) data.set([...BACKGROUND, 255], o);
  return { width, height, data };
}

/** Pinta un rectángulo en mm, con la fracción exacta de cada píxel que cubre (antialias). */
function fillRect(buf: PixelBuffer, r: Rect, color: RGB): void {
  const [x0, x1, y0, y1] = [r.x * PX, (r.x + r.w) * PX, r.y * PX, (r.y + r.h) * PX];
  for (let py = Math.floor(y0); py < Math.ceil(y1); py++) {
    for (let px = Math.floor(x0); px < Math.ceil(x1); px++) {
      const cover = (Math.min(px + 1, x1) - Math.max(px, x0)) * (Math.min(py + 1, y1) - Math.max(py, y0));
      const o = (py * buf.width + px) * 4;
      for (let c = 0; c < 3; c++) buf.data[o + c] = buf.data[o + c] + cover * (color[c] - buf.data[o + c]);
    }
  }
}

/**
 * Los 5 casilleros de T1 corridos en x (`dx` mm, o `dx(x)` para cada borde vertical en x) y `dy` mm en y: el contorno
 * gris de 0,4 mm centrado en el borde, como lo dibuja slipSvg, y una barra gris corta en la línea base del rótulo,
 * como el trazo horizontal de un número.
 */
function drawBoxes(buf: PixelBuffer, dx: number | ((x: number) => number) = 0, dy = 0, skip: number[] = []): void {
  const s = STROKE_MM / 2;
  const shift = typeof dx === 'number' ? () => dx : dx;
  boxRects(LAYOUT_T1, 5).forEach((b, i) => {
    if (skip.includes(i)) return;
    const left = b.x + shift(b.x);
    const right = b.x + b.w + shift(b.x + b.w);
    const y = b.y + dy;
    fillRect(buf, { x: left - s, y: y - s, w: right - left + STROKE_MM, h: STROKE_MM }, BOX_GRAY);
    fillRect(buf, { x: left - s, y: y + b.h - s, w: right - left + STROKE_MM, h: STROKE_MM }, BOX_GRAY);
    fillRect(buf, { x: left - s, y: y - s, w: STROKE_MM, h: b.h + STROKE_MM }, BOX_GRAY);
    fillRect(buf, { x: right - s, y: y - s, w: STROKE_MM, h: b.h + STROKE_MM }, BOX_GRAY);
    fillRect(buf, { x: (left + right) / 2 - 1, y: LAYOUT_T1.box.labelY + dy - 0.35, w: 2, h: 0.35 }, BOX_GRAY);
  });
}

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

function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det];
}

/** La homografía que resuelve matchSlip con un QR exacto y el otro (`which`) girado `deg` grados sobre su centro. */
function tilted(truth: Mat3, which: 'A' | 'B', deg: number): Mat3 {
  const t = (deg * Math.PI) / 180;
  const q = which === 'A' ? LAYOUT_T1.qrA : LAYOUT_T1.qrB;
  const c = { x: q.x + LAYOUT_T1.qrSize / 2, y: q.y + LAYOUT_T1.qrSize / 2 };
  const rot = (p: Point) => ({
    x: c.x + (p.x - c.x) * Math.cos(t) - (p.y - c.y) * Math.sin(t),
    y: c.y + (p.x - c.x) * Math.sin(t) + (p.y - c.y) * Math.cos(t),
  });
  return solveHomography((['A', 'B'] as const).flatMap((k) =>
    qrCorners(LAYOUT_T1, k).map((from) => ({ from, to: applyHomography(truth, k === which ? rot(from) : from) }))));
}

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
