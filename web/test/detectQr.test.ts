import { expect, it } from 'vitest';
import type { QrDetection } from '@tiza/shared';
import { dedupeDetections } from '../src/imaging/detectQr';

/** A square detection of side `side` with the top-left corner at (x, y). */
const square = (text: string, x: number, y: number, side = 100): QrDetection => ({
  text,
  corners: [{ x, y }, { x: x + side, y }, { x: x + side, y: y + side }, { x, y: y + side }],
});

it('keeps one of two equal detections', () => {
  const first = square('T1:TEST0001:17:A', 100, 100);
  expect(dedupeDetections([first, square('T1:TEST0001:17:A', 103, 98)])).toEqual([first]);
});
it('keeps two detections of the same text with distant centers', () => {
  const dets = [square('T1:TEST0001:17:A', 100, 100), square('T1:TEST0001:17:A', 600, 100)];
  expect(dedupeDetections(dets)).toEqual(dets);
});
it('keeps two detections of different text in the same place', () => {
  const dets = [square('T1:TEST0001:17:A', 100, 100), square('T1:TEST0001:17:B', 100, 100)];
  expect(dedupeDetections(dets)).toEqual(dets);
});
