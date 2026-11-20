import { describe, expect, it, vi } from 'vitest';
import {
  LAYOUT_T1,
  PX_PER_MM,
  applyHomography,
  boxRects,
  matchSlip,
  qrCorners,
  type Mat3,
  type QrDetection,
  type Rect,
} from '@tiza/shared';
import type { BoxEdgeOffsets, BoxEdges } from '../src/imaging/boxEdges';
import { cropBoxes } from '../src/imaging/boxFit';
import { composeMontage } from '../src/imaging/montage';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { rectifyFromDetections, rectifySlip, type RectifiedSlip, type RectifyResult } from '../src/imaging/rectifySlip';
import { warpRegion } from '../src/imaging/warp';
import { paintSlip, pixelAt } from './helpers';
import { BOX_GRAY, H, blankPhoto, drawBoxes, fillRect, tiltedDetections } from './slipPhoto';

// rectifySlip detecta los QR con zxing; aquí el detector devuelve las detecciones que fija cada prueba y cuenta las
// veces que se lo llama.
const detector = vi.hoisted(() => ({ detections: [] as QrDetection[], calls: 0 }));
vi.mock('../src/imaging/detectQr', () => ({
  detectQrs: async () => {
    detector.calls++;
    return detector.detections;
  },
}));

const dets = (h: Mat3, seatB = 17) => [
  { text: 'T1:TEST0001:17:A', corners: qrCorners(LAYOUT_T1, 'A').map((p) => applyHomography(h, p)) },
  { text: `T1:TEST0001:${seatB}:B`, corners: qrCorners(LAYOUT_T1, 'B').map((p) => applyHomography(h, p)) },
];

// La tira derecha y la misma girada 180° en la foto de 1400 x 760 de paintSlip: el píxel (i, j) de una es el
// (1399 - i, 759 - j) de la otra.
const UPRIGHT: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
const UPSIDE_DOWN: Mat3 = [-6, 0, 1350, 0, -6, 690, 0, 0, 1];
// paintSlip pinta el casillero i (desde 0) de (40i + 40, 0, 0).
const BOX_COLOURS = [40, 80, 120, 160, 200].map((r) => [r, 0, 0, 255]);

function slipOf(r: RectifyResult): RectifiedSlip {
  if (!r.ok) throw new Error(`no se enderezó: ${r.reason}`);
  return r.slip;
}

/** El color RGBA de un búfer de un solo color, o null si tiene más de uno. */
function uniformColour(buf: PixelBuffer): number[] | null {
  const first = Array.from(buf.data.subarray(0, 4));
  for (let o = 4; o < buf.data.length; o += 4) {
    for (let c = 0; c < 4; c++) if (buf.data[o + c] !== first[c]) return null;
  }
  return first;
}

it('devuelve identidad, casilleros y vista', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  const r = rectifyFromDetections(paintSlip(h), dets(h), 5);
  expect(r.ok && [r.slip.ticketId, r.slip.seat, r.slip.boxes.length]).toEqual(['TEST0001', 17, 5]);
  expect(r.ok && [r.slip.boxesView.width, r.slip.boxesView.height]).toEqual([1720, 300]);
});
it('informa el residuo y la escala de la foto', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  const r = rectifyFromDetections(paintSlip(h), dets(h), 5);
  expect(r.ok && r.slip.residualPx).toBeCloseTo(0, 6);
  expect(r.ok && r.slip.scalePxPerMm).toBeCloseTo(6, 3);
});
it('con { refine: false } devuelve la matriz de matchSlip y no refina', () => {
  const h: Mat3 = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1];
  const detections = dets(h);
  const r = rectifyFromDetections(paintSlip(h), detections, 5, { refine: false });
  const m = matchSlip(LAYOUT_T1, detections);
  expect(r.ok && m.ok && r.slip.slipToImage).toEqual(m.ok && m.slip.slipToImage);
  expect(r.ok && r.slip.slipToImage.map((v, i) => Math.abs(v - h[i]) < 1e-6)).toEqual(Array(9).fill(true));
  expect(r.ok && r.slip.refinement).toBeNull();
});
it('por defecto intenta refinar; sin trazo impreso que medir, deja la matriz de matchSlip', () => {
  // paintSlip pinta los casilleros llenos, sin el contorno gris de slipSvg: no hay bordes que medir.
  const h: Mat3 = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1];
  const detections = dets(h);
  const slip = slipOf(rectifyFromDetections(paintSlip(h), detections, 5));
  const m = matchSlip(LAYOUT_T1, detections);
  expect(slip.refinement).toEqual({ refined: false, reason: 'too_few_vertices', pass: 1, vertices: 0, boxesUsed: [] });
  expect(slip.slipToImage).toEqual(m.ok && m.slip.slipToImage);
});
it('rechaza una foto tomada de muy lejos', () => {
  const h: Mat3 = [3, 0, 50, 0, 3, 70, 0, 0, 1];
  expect(rectifyFromDetections(paintSlip(h), dets(h), 5)).toEqual({ ok: false, reason: 'too_small' });
});
it('propaga el motivo cuando hay dos tiras', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  expect(rectifyFromDetections(paintSlip(h), dets(h, 18), 5)).toEqual({ ok: false, reason: 'multiple_slips' });
});
it('rechaza una tira que se sale de la foto', () => {
  const h: Mat3 = [6, 0, -100, 0, 6, 70, 0, 0, 1];
  expect(rectifyFromDetections(paintSlip(h), dets(h), 5)).toEqual({ ok: false, reason: 'out_of_frame' });
});

describe.each([
  ['por defecto', {}],
  ['con { refine: false }', { refine: false }],
] as const)('recortes de casillero, %s', (_, opts) => {
  it('miden 290 x 190, van en orden y cada uno es del color de su casillero de borde a borde', () => {
    const slip = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 5, opts));
    // 32 x 22 mm menos cropInset (1,5 mm) por lado, a 10 px por mm.
    expect(slip.boxes.map((b) => [b.width, b.height])).toEqual(Array(5).fill([290, 190]));
    expect(slip.boxes.map((b) => pixelAt(b, 145, 95))).toEqual(BOX_COLOURS);
    expect(slip.boxes.map(uniformColour)).toEqual(BOX_COLOURS);
  });
  it('la foto al revés da los mismos recortes y la misma vista', () => {
    const upright = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 5, opts));
    const upsideDown = slipOf(rectifyFromDetections(paintSlip(UPSIDE_DOWN), dets(UPSIDE_DOWN), 5, opts));
    expect([upsideDown.ticketId, upsideDown.seat]).toEqual([upright.ticketId, upright.seat]);
    expect(upsideDown.boxes).toEqual(upright.boxes);
    expect(upsideDown.boxesView).toEqual(upright.boxesView);
  });
});

it('rectifySlip refina por defecto y pasa las opciones a rectifyFromDetections', async () => {
  const photo = paintSlip(UPRIGHT);
  detector.detections = dets(UPRIGHT);
  const byDefault = await rectifySlip(photo, 5);
  expect(byDefault).toEqual(rectifyFromDetections(photo, dets(UPRIGHT), 5));
  expect(slipOf(byDefault).refinement).not.toBeNull();
  const raw = await rectifySlip(photo, 5, { refine: false });
  expect(raw).toEqual(rectifyFromDetections(photo, dets(UPRIGHT), 5, { refine: false }));
  expect(slipOf(raw).refinement).toBeNull();
});

// --- Ajuste por casillero, control de los recortes y vista invertida. ---

/** Las detecciones exactas de la tira fotografiada con H: matchSlip da H. */
const EXACT = tiltedDetections(H, 0);
const BOX_3 = boxRects(LAYOUT_T1, 5)[2];

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/** Bordes medidos armados a mano: cropBoxes solo mira `boxes`. */
function edgesOf(boxes: BoxEdgeOffsets[]): BoxEdges {
  return { boxes, maxAbsMm: null, maxMeasuredAbsMm: null, missing: 0 };
}

/**
 * La tira entera a 10 px por mm (con H, un mm de la tira son 10 píxeles de la foto), con un color distinto en cada
 * píxel: un recorte corrido no coincide con otro.
 */
function texturedPhoto(): PixelBuffer {
  const photo = blankPhoto();
  for (let y = 0; y < photo.height; y++) {
    for (let x = 0; x < photo.width; x++) photo.data.set([x & 255, y & 255, ((x >> 8) << 4) | (y >> 8), 255], (y * photo.width + x) * 4);
  }
  return photo;
}

it('en la tira sintética exacta: refina, boxFit todo box, recortes de 290 x 190 y cropFlags todo false', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const slip = slipOf(rectifyFromDetections(photo, EXACT, 5));
  expect(slip.refinement?.refined).toBe(true);
  expect(slip.boxFit).toEqual(Array(5).fill('box'));
  expect(slip.boxes.map((b) => [b.width, b.height])).toEqual(Array(5).fill([290, 190]));
  expect(slip.cropFlags).toEqual(Array(5).fill(false));
});

it('cropFlags marca solo el recorte que tiene un borde impreso adentro', () => {
  // Una línea gris como el trazo impreso, 1,2 mm adentro del lado izquierdo del recorte del casillero 2: a 2,7 mm del
  // borde, no hace par con él (2 ± 0,4 mm), así que los bordes se siguen midiendo.
  const photo = blankPhoto();
  drawBoxes(photo);
  const b = boxRects(LAYOUT_T1, 5)[1];
  fillRect(photo, { x: b.x + LAYOUT_T1.cropInset + 1.2 - 0.2, y: b.y, w: 0.4, h: b.h }, BOX_GRAY);
  const slip = slipOf(rectifyFromDetections(photo, EXACT, 5));
  expect(slip.refinement?.refined).toBe(true);
  expect(slip.boxFit).toEqual(Array(5).fill('box'));
  expect(slip.cropFlags).toEqual([false, true, false, false, false]);
});

it('cropBoxes: el casillero 3 con left y right en +0,8 mm sale 8 píxeles más a la derecha, con boxFit box', () => {
  const photo = texturedPhoto();
  const zero: BoxEdgeOffsets = { left: 0, right: 0, top: 0, bottom: 0 };
  const base = cropBoxes(photo, H, 5, edgesOf(Array(5).fill(zero)));
  const shifted = cropBoxes(photo, H, 5, edgesOf(Array.from({ length: 5 }, (_, k) => (k === 2 ? { ...zero, left: 0.8, right: 0.8 } : zero))));
  expect(base.boxFit).toEqual(Array(5).fill('box'));
  expect(shifted.boxFit).toEqual(Array(5).fill('box'));
  const [b, s] = [base.boxes[2], shifted.boxes[2]];
  expect([s.width, s.height]).toEqual([290, 190]);
  // El recorte sin corrimiento empieza en el píxel (775, 705) de la foto; el corrido, 8 píxeles más a la derecha.
  expect(pixelAt(b, 0, 0)).toEqual(pixelAt(photo, 775, 705));
  expect(pixelAt(s, 0, 0)).toEqual(pixelAt(photo, 783, 705));
  for (const [x, y] of [[0, 0], [100, 50], [281, 189]]) expect(pixelAt(s, x, y)).toEqual(pixelAt(b, x + 8, y));
  // Los demás casilleros no cambian.
  for (const k of [0, 1, 3, 4]) expect(shifted.boxes[k]).toEqual(base.boxes[k]);
});

it('cropBoxes: con un borde del casillero 3 sin medir, su recorte sale de la matriz y boxFit es slip', () => {
  const photo = texturedPhoto();
  const off: BoxEdgeOffsets = { left: 0.8, right: 0.8, top: 0, bottom: 0 };
  const r = cropBoxes(photo, H, 5, edgesOf(Array.from({ length: 5 }, (_, k) => (k === 2 ? { ...off, top: null } : off))));
  expect(r.boxFit).toEqual(['box', 'box', 'slip', 'box', 'box']);
  expect(r.boxes[2]).toEqual(warpRegion(photo, H, inset(BOX_3, LAYOUT_T1.cropInset), PX_PER_MM));
  expect(pixelAt(r.boxes[2], 0, 0)).toEqual(pixelAt(photo, 775, 705));
});

it('una foto sin casilleros impresos no se refina: boxFit todo slip y cropFlags todo true', () => {
  const slip = slipOf(rectifyFromDetections(blankPhoto(), EXACT, 5));
  expect(slip.refinement).toMatchObject({ refined: false, reason: 'too_few_vertices' });
  expect(slip.boxFit).toEqual(Array(5).fill('slip'));
  expect(slip.cropFlags).toEqual(Array(5).fill(true));
});

it('con { refine: false } no se miden los bordes: boxFit todo slip y cropFlags todo true', () => {
  const photo = blankPhoto();
  drawBoxes(photo);
  const slip = slipOf(rectifyFromDetections(photo, EXACT, 5, { refine: false }));
  expect(slip.refinement).toBeNull();
  expect(slip.boxFit).toEqual(Array(5).fill('slip'));
  expect(slip.cropFlags).toEqual(Array(5).fill(true));
});

it('boxesViewReversed tiene los recortes en orden inverso', () => {
  const slip = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 5));
  expect(slip.boxesViewReversed).toEqual(composeMontage(slip.boxes, [4, 3, 2, 1, 0]));
  // Primero el casillero 5 y después el 4: recortes de 290 px con huecos de 20.
  expect(pixelAt(slip.boxesViewReversed, 145, 95)).toEqual(BOX_COLOURS[4]);
  expect(pixelAt(slip.boxesViewReversed, 290 + 20 + 145, 95)).toEqual(BOX_COLOURS[3]);
  const three = slipOf(rectifyFromDetections(paintSlip(UPRIGHT), dets(UPRIGHT), 3));
  expect(three.boxesViewReversed).toEqual(composeMontage(three.boxes, [2, 1, 0]));
});

it.each([0, 6])('boxCount %d lanza RangeError antes de mirar los QR', async (n) => {
  const photo: PixelBuffer = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  // Sin QR, matchSlip respondería no_qr: que lance muestra que boxCount se valida antes.
  expect(() => rectifyFromDetections(photo, [], n)).toThrow(RangeError);
  detector.calls = 0;
  await expect(rectifySlip(photo, n)).rejects.toThrow(RangeError);
  expect(detector.calls).toBe(0);
});
