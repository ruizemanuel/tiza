import { expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, matchSlip, qrCorners, type Mat3 } from '@tiza/shared';
import { rectifyFromDetections } from '../src/imaging/rectifySlip';
import { paintSlip } from './helpers';

const dets = (h: Mat3, seatB = 17) => [
  { text: 'T1:TEST0001:17:A', corners: qrCorners(LAYOUT_T1, 'A').map((p) => applyHomography(h, p)) },
  { text: `T1:TEST0001:${seatB}:B`, corners: qrCorners(LAYOUT_T1, 'B').map((p) => applyHomography(h, p)) },
];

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
it('devuelve la matriz de matchSlip', () => {
  const h: Mat3 = [6, 0.2, 50, -0.1, 6, 70, 0.0001, 0, 1];
  const detections = dets(h);
  const r = rectifyFromDetections(paintSlip(h), detections, 5);
  const m = matchSlip(LAYOUT_T1, detections);
  expect(r.ok && m.ok && r.slip.slipToImage).toEqual(m.ok && m.slip.slipToImage);
  expect(r.ok && r.slip.slipToImage.map((v, i) => Math.abs(v - h[i]) < 1e-6)).toEqual(Array(9).fill(true));
  // Sin { refine: true } no se refina: es lo que usa el producto hasta la tarea 12.
  expect(r.ok && r.slip.refinement).toBeNull();
  const same = rectifyFromDetections(paintSlip(h), detections, 5, { refine: false });
  expect(same.ok && same.slip.slipToImage).toEqual(m.ok && m.slip.slipToImage);
  expect(same.ok && same.slip.refinement).toBeNull();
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
