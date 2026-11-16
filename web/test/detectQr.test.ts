import { expect, it } from 'vitest';
import type { QrDetection } from '@tiza/shared';
import { dedupeDetections } from '../src/imaging/detectQr';

/** Detección cuadrada de lado `side` con la esquina superior izquierda en (x, y). */
const square = (text: string, x: number, y: number, side = 100): QrDetection => ({
  text,
  corners: [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }],
});

it('deja una sola de dos detecciones iguales', () => {
  const first = square('T1:TEST0001:17:A', 100, 100);
  expect(dedupeDetections([first, square('T1:TEST0001:17:A', 103, 98)])).toEqual([first]);
});
it('conserva dos detecciones del mismo texto con los centros alejados', () => {
  const dets = [square('T1:TEST0001:17:A', 100, 100), square('T1:TEST0001:17:A', 600, 100)];
  expect(dedupeDetections(dets)).toEqual(dets);
});
it('conserva dos detecciones de distinto texto en el mismo lugar', () => {
  const dets = [square('T1:TEST0001:17:A', 100, 100), square('T1:TEST0001:17:B', 100, 100)];
  expect(dedupeDetections(dets)).toEqual(dets);
});
