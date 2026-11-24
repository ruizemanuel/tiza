import { expect, it } from 'vitest';
import { LAYOUT_T1, boxRects, type Mat3 } from '@tiza/shared';
import { photoScaleAt, warpRegion } from '../src/imaging/warp';
import { paintSlip, pixelAt } from './helpers';
// paintSlip(h): synthetic 1400 x 760 px photo, white background, where box i of T1,
// projected with the homography h, is painted with color (40*i+40, 0, 0).

const boxes = boxRects(LAYOUT_T1, 5);

it('crops each box with its color, at 10 px per mm', () => {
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
it('gives the same crop with the photo upside down', () => {
  const h: Mat3 = [-6, 0, 1310, 0, -6, 664, 0, 0, 1];
  const out = warpRegion(paintSlip(h), h, boxes[3], 10);
  expect(pixelAt(out, 160, 110)).toEqual([160, 0, 0, 255]);
});
it('measures the scale of the photo', () => {
  expect(photoScaleAt([6, 0, 50, 0, 6, 70, 0, 0, 1], boxes[0])).toBeCloseTo(6, 3);
});
it('measures the scale by the most compressed direction', () => {
  expect(photoScaleAt([6, 0, 50, 0, 4, 70, 0, 0, 1], boxes[0])).toBeCloseTo(4, 3);
});
it('paints opaque white what falls outside the photo', () => {
  const h: Mat3 = [6, 0, -100, 0, 6, 70, 0, 0, 1];
  const out = warpRegion(paintSlip(h), h, { x: 0, y: 69, w: 10, h: 10 }, 10);
  expect(pixelAt(out, 5, 5)).toEqual([255, 255, 255, 255]);
});
