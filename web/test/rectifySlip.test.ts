import { describe, expect, it, vi } from 'vitest';
import { LAYOUT_T1, applyHomography, matchSlip, qrCorners, type Mat3, type QrDetection } from '@tiza/shared';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { rectifyFromDetections, rectifySlip, type RectifiedSlip, type RectifyResult } from '../src/imaging/rectifySlip';
import { paintSlip, pixelAt } from './helpers';

// rectifySlip detecta los QR con zxing; aquí el detector devuelve las detecciones que fija cada prueba.
const detector = vi.hoisted(() => ({ detections: [] as QrDetection[] }));
vi.mock('../src/imaging/detectQr', () => ({ detectQrs: async () => detector.detections }));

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
