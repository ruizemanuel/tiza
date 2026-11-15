// shared/test/layout.test.ts
import { expect, it } from 'vitest';
import { LAYOUT_T1, boxRects, boxesViewRect, qrCorners } from '../src/index';

it('ubica los casilleros de T1', () => {
  expect(boxRects(LAYOUT_T1, 5)).toEqual([
    { x: 8, y: 69, w: 32, h: 22 }, { x: 42, y: 69, w: 32, h: 22 }, { x: 76, y: 69, w: 32, h: 22 },
    { x: 110, y: 69, w: 32, h: 22 }, { x: 144, y: 69, w: 32, h: 22 },
  ]);
  expect(boxRects(LAYOUT_T1, 3)).toHaveLength(3);
  expect(() => boxRects(LAYOUT_T1, 6)).toThrow();
  expect(() => boxRects(LAYOUT_T1, 0)).toThrow();
});
it('la vista de casilleros no toca enunciados ni QR', () => {
  const v = boxesViewRect(LAYOUT_T1, 5);
  expect(v).toEqual({ x: 6, y: 63, w: 172, h: 30 });
  expect(v.y).toBeGreaterThanOrEqual(LAYOUT_T1.questions.y + LAYOUT_T1.questions.h);
  expect(v.x + v.w).toBeLessThan(LAYOUT_T1.qrB.x - 3);
  expect(() => boxesViewRect(LAYOUT_T1, 6)).toThrow();
  expect(() => boxesViewRect(LAYOUT_T1, 0)).toThrow();
});
it('da las esquinas de los QR en orden TL, TR, BR, BL', () => {
  expect(qrCorners(LAYOUT_T1, 'A')).toEqual([{ x: 8, y: 8 }, { x: 26, y: 8 }, { x: 26, y: 26 }, { x: 8, y: 26 }]);
  expect(qrCorners(LAYOUT_T1, 'B')[2]).toEqual({ x: 202, y: 91 });
});
