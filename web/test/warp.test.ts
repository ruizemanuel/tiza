import { expect, it } from 'vitest';
import { LAYOUT_T1, boxRects, type Mat3 } from '@tiza/shared';
import { photoScaleAt, warpRegion } from '../src/imaging/warp';
import { paintSlip, pixelAt } from './helpers';
// paintSlip(h): foto sintética de 1400 x 760 px, fondo blanco, donde el casillero i de T1,
// proyectado con la homografía h, está pintado de color (40*i+40, 0, 0).

const boxes = boxRects(LAYOUT_T1, 5);

it('recorta cada casillero con su color, a 10 px por mm', () => {
  const h: Mat3 = [6, 0, 50, 0, 6, 70, 0, 0, 1];
  const photo = paintSlip(h);
  boxes.forEach((b, i) => {
    const inset = { x: b.x + 1.5, y: b.y + 1.5, w: b.w - 3, h: b.h - 3 };
    const out = warpRegion(photo, h, inset, 10);
    expect([out.width, out.height]).toEqual([290, 190]);
    expect(pixelAt(out, 145, 95)).toEqual([40 * i + 40, 0, 0, 255]);
    expect(pixelAt(out, 2, 2)).toEqual([40 * i + 40, 0, 0, 255]);
  });
});
it('da el mismo recorte con la foto cabeza abajo', () => {
  const h: Mat3 = [-6, 0, 1310, 0, -6, 664, 0, 0, 1];
  const out = warpRegion(paintSlip(h), h, boxes[3], 10);
  expect(pixelAt(out, 160, 110)).toEqual([160, 0, 0, 255]);
});
it('mide la escala de la foto', () => {
  expect(photoScaleAt([6, 0, 50, 0, 6, 70, 0, 0, 1], boxes[0])).toBeCloseTo(6, 3);
});
it('mide la escala por la dirección más comprimida', () => {
  expect(photoScaleAt([6, 0, 50, 0, 4, 70, 0, 0, 1], boxes[0])).toBeCloseTo(4, 3);
});
it('pinta de blanco opaco lo que cae fuera de la foto', () => {
  const h: Mat3 = [6, 0, -100, 0, 6, 70, 0, 0, 1];
  const out = warpRegion(paintSlip(h), h, { x: 0, y: 69, w: 10, h: 10 }, 10);
  expect(pixelAt(out, 5, 5)).toEqual([255, 255, 255, 255]);
});
