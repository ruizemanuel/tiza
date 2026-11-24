// shared/test/homography.test.ts
import { expect, it } from 'vitest';
import vectors from '../vectors/homography.json';
import { LAYOUT_T1, applyHomography, qrCorners, solveHomography, type Mat3, type Point } from '../src/index';

const mm = [...qrCorners(LAYOUT_T1, 'A'), ...qrCorners(LAYOUT_T1, 'B')];
const project = (h: Mat3) => (p: Point) => applyHomography(h, p);
const close = (a: Point, b: Point, tol: number) => Math.hypot(a.x - b.x, a.y - b.y) < tol;

it('recovers a known perspective with 8 points', () => {
  const truth: Mat3 = [14, 0.8, 120, -0.5, 13.5, 300, 0.00002, 0.00004, 1];
  const h = solveHomography(mm.map((from) => ({ from, to: project(truth)(from) })));
  expect(close(applyHomography(h, { x: 160, y: 80 }), project(truth)({ x: 160, y: 80 }), 1e-6)).toBe(true);
});
it('works with the photo upside down', () => {
  const rot180: Mat3 = [-14, 0, 3060, 0, -14, 1500, 0, 0, 1];
  const h = solveHomography(mm.map((from) => ({ from, to: project(rot180)(from) })));
  expect(close(applyHomography(h, { x: 8, y: 69 }), { x: 2948, y: 534 }, 1e-6)).toBe(true);
});
it('tolerates a pixel of noise in the corners', () => {
  const truth: Mat3 = [14, 0, 100, 0, 14, 200, 0, 0, 1];
  const noise = [0.8, -0.6, 0.3, -0.9, 0.5, 0.7, -0.4, 0.2];
  const h = solveHomography(mm.map((from, i) => {
    const t = project(truth)(from);
    return { from, to: { x: t.x + noise[i], y: t.y - noise[i] } };
  }));
  expect(close(applyHomography(h, { x: 92, y: 80 }), project(truth)({ x: 92, y: 80 }), 3)).toBe(true);
});
it('works with the photo rotated 90 degrees', () => {
  const rot90: Mat3 = [0, -14, 1500, 14, 0, 100, 0, 0, 1];
  const h = solveHomography(mm.map((from) => ({ from, to: project(rot90)(from) })));
  expect(close(applyHomography(h, { x: 8, y: 69 }), { x: 534, y: 212 }, 1e-6)).toBe(true);
});
it('requires at least 4 pairs', () => {
  expect(() => solveHomography(mm.slice(0, 3).map((from) => ({ from, to: from })))).toThrow();
});
it.each(vectors)('vector $name', (v) => {
  expect(close(applyHomography(solveHomography(v.pairs), v.query), v.expect, v.tolerance)).toBe(true);
});
