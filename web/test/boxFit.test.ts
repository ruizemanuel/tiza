import { expect, it } from 'vitest';
import { LAYOUT_T1, boxRects } from '@tiza/shared';
import type { BoxEdgeOffsets } from '../src/imaging/boxEdges';
import { BOX_SIZE_TOL_MM, perBoxCropRect } from '../src/imaging/boxFit';

// Box 3 of T1: x 76, y 69, 32 x 22 mm.
const BOX = boxRects(LAYOUT_T1, 5)[2];
const INSET = LAYOUT_T1.cropInset;
const ZERO: BoxEdgeOffsets = { left: 0, right: 0, top: 0, bottom: 0 };

it('all four edges at 0: the box shrunk 1.5 mm per side', () => {
  expect(perBoxCropRect(BOX, ZERO, INSET)).toEqual({ x: 77.5, y: 70.5, w: 29, h: 19 });
});

it('left and right shifted +0.8 mm: the rectangle shifted 0.8 mm to the right, the same size', () => {
  expect(perBoxCropRect(BOX, { ...ZERO, left: 0.8, right: 0.8 }, INSET)).toEqual({ x: 78.3, y: 70.5, w: 29, h: 19 });
  expect(perBoxCropRect(BOX, { left: -0.5, right: -0.5, top: 1.2, bottom: 1.2 }, INSET)).toEqual({ x: 77, y: 71.7, w: 29, h: 19 });
});

it.each(['left', 'right', 'top', 'bottom'] as const)('edge %s not measured: null', (edge) => {
  expect(perBoxCropRect(BOX, { ...ZERO, [edge]: null }, INSET)).toBeNull();
});

it('box measured 1 mm wider or taller than the design: null; up to BOX_SIZE_TOL_MM, accepted', () => {
  expect(BOX_SIZE_TOL_MM).toBe(0.6);
  expect(perBoxCropRect(BOX, { ...ZERO, right: 1 }, INSET)).toBeNull();
  expect(perBoxCropRect(BOX, { ...ZERO, top: -0.5, bottom: 0.5 }, INSET)).toBeNull();
  expect(perBoxCropRect(BOX, { ...ZERO, left: 0.4, right: -0.4 }, INSET)).toBeNull(); // 0.8 mm narrower
  expect(perBoxCropRect(BOX, { ...ZERO, right: 0.6 }, INSET)).toEqual({ x: 77.5, y: 70.5, w: 29.6, h: 19 });
  expect(perBoxCropRect(BOX, { ...ZERO, top: 0.6 }, INSET)).toEqual({ x: 77.5, y: 71.1, w: 29, h: 18.4 });
});

it('each rectangle value is rounded to 0.1 mm, one pixel at PX_PER_MM', () => {
  // x' = 76.04 and w' = 32.09: 77.54 → 77.5 and 29.09 → 29.1.
  // y' = 68.96 and h' = 22.07: 70.46 → 70.5 and 19.07 → 19.1.
  expect(perBoxCropRect(BOX, { left: 0.04, right: 0.13, top: -0.04, bottom: 0.03 }, INSET))
    .toEqual({ x: 77.5, y: 70.5, w: 29.1, h: 19.1 });
  // With another inset: 76.26 + 2 = 78.26 → 78.3; 31.98 - 4 = 27.98 → 28.
  expect(perBoxCropRect(BOX, { left: 0.26, right: 0.24, top: 0, bottom: 0 }, 2)).toEqual({ x: 78.3, y: 71, w: 28, h: 18 });
});
