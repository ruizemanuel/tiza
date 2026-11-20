import { expect, it } from 'vitest';
import { LAYOUT_T1, boxRects } from '@tiza/shared';
import type { BoxEdgeOffsets } from '../src/imaging/boxEdges';
import { BOX_SIZE_TOL_MM, perBoxCropRect } from '../src/imaging/boxFit';

// El casillero 3 de T1: x 76, y 69, 32 x 22 mm.
const BOX = boxRects(LAYOUT_T1, 5)[2];
const INSET = LAYOUT_T1.cropInset;
const ZERO: BoxEdgeOffsets = { left: 0, right: 0, top: 0, bottom: 0 };

it('los cuatro bordes en 0: el casillero achicado 1,5 mm por lado', () => {
  expect(perBoxCropRect(BOX, ZERO, INSET)).toEqual({ x: 77.5, y: 70.5, w: 29, h: 19 });
});

it('left y right corridos +0,8 mm: el rectángulo corrido 0,8 mm a la derecha, del mismo tamaño', () => {
  expect(perBoxCropRect(BOX, { ...ZERO, left: 0.8, right: 0.8 }, INSET)).toEqual({ x: 78.3, y: 70.5, w: 29, h: 19 });
  expect(perBoxCropRect(BOX, { left: -0.5, right: -0.5, top: 1.2, bottom: 1.2 }, INSET)).toEqual({ x: 77, y: 71.7, w: 29, h: 19 });
});

it.each(['left', 'right', 'top', 'bottom'] as const)('el borde %s sin medir: null', (edge) => {
  expect(perBoxCropRect(BOX, { ...ZERO, [edge]: null }, INSET)).toBeNull();
});

it('el casillero medido 1 mm más ancho o más alto que el diseño: null; hasta BOX_SIZE_TOL_MM, se acepta', () => {
  expect(BOX_SIZE_TOL_MM).toBe(0.6);
  expect(perBoxCropRect(BOX, { ...ZERO, right: 1 }, INSET)).toBeNull();
  expect(perBoxCropRect(BOX, { ...ZERO, top: -0.5, bottom: 0.5 }, INSET)).toBeNull();
  expect(perBoxCropRect(BOX, { ...ZERO, left: 0.4, right: -0.4 }, INSET)).toBeNull(); // 0,8 mm más angosto
  expect(perBoxCropRect(BOX, { ...ZERO, right: 0.6 }, INSET)).toEqual({ x: 77.5, y: 70.5, w: 29.6, h: 19 });
  expect(perBoxCropRect(BOX, { ...ZERO, top: 0.6 }, INSET)).toEqual({ x: 77.5, y: 71.1, w: 29, h: 18.4 });
});

it('cada valor del rectángulo se redondea a 0,1 mm, un píxel a PX_PER_MM', () => {
  // x' = 76,04 y w' = 32,09: 77,54 → 77,5 y 29,09 → 29,1. y' = 68,96 y h' = 22,07: 70,46 → 70,5 y 19,07 → 19,1.
  expect(perBoxCropRect(BOX, { left: 0.04, right: 0.13, top: -0.04, bottom: 0.03 }, INSET))
    .toEqual({ x: 77.5, y: 70.5, w: 29.1, h: 19.1 });
  // Con otro achique: 76,26 + 2 = 78,26 → 78,3; 31,98 - 4 = 27,98 → 28.
  expect(perBoxCropRect(BOX, { left: 0.26, right: 0.24, top: 0, bottom: 0 }, 2)).toEqual({ x: 78.3, y: 71, w: 28, h: 18 });
});
