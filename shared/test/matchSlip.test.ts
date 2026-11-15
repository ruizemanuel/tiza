// shared/test/matchSlip.test.ts
import { expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, matchSlip, qrCorners, type Mat3 } from '../src/index';

const truth: Mat3 = [14, 0, 100, 0, 14, 200, 0, 0, 1];
const det = (text: string, corner: 'A' | 'B') =>
  ({ text, corners: qrCorners(LAYOUT_T1, corner).map((p) => applyHomography(truth, p)) });
const a17 = det('T1:TEST0001:17:A', 'A');
const b17 = det('T1:TEST0001:17:B', 'B');
const b17ThreeCorners = { ...b17, corners: b17.corners.slice(0, 3) };
const a17NaN = { ...a17, corners: [{ x: NaN, y: a17.corners[0].y }, ...a17.corners.slice(1)] };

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
it('el residuo delata las esquinas de B rotadas un lugar', () => {
  const [tl, tr, br, bl] = b17.corners;
  const r = matchSlip(LAYOUT_T1, [a17, { ...b17, corners: [tr, br, bl, tl] }]);
  expect(r.ok).toBe(true);
  expect(r.ok && r.slip.residualPx).toBeGreaterThan(10);
});
it('endereza la foto cabeza abajo a la misma tira', () => {
  const rot180: Mat3 = [-14, 0, 3060, 0, -14, 1500, 0, 0, 1];
  const flipped = (text: string, corner: 'A' | 'B') =>
    ({ text, corners: qrCorners(LAYOUT_T1, corner).map((p) => applyHomography(rot180, p)) });
  const r = matchSlip(LAYOUT_T1, [flipped('T1:TEST0001:17:B', 'B'), flipped('T1:TEST0001:17:A', 'A')]);
  expect(r.ok && [r.slip.ticketId, r.slip.seat]).toEqual(['TEST0001', 17]);
  expect(r.ok && applyHomography(r.slip.slipToImage, { x: 8, y: 69 })).toEqual({ x: expect.closeTo(2948, 6), y: expect.closeTo(534, 6) });
});
