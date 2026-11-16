import { expect, it } from 'vitest';
import { composeMontage } from '../src/imaging/montage';
import { pixelAt, solid } from './helpers';   // solid(w, h, [r,g,b])

it('ordena los casilleros y deja separación blanca', () => {
  const m = composeMontage([solid(10, 8, [255, 0, 0]), solid(10, 8, [0, 255, 0])], [1, 0], 4);
  expect([m.width, m.height]).toEqual([24, 8]);
  expect(pixelAt(m, 2, 2)).toEqual([0, 255, 0, 255]);
  expect(pixelAt(m, 11, 2)).toEqual([255, 255, 255, 255]);
  expect(pixelAt(m, 16, 2)).toEqual([255, 0, 0, 255]);
});
it('centra en vertical los casilleros más bajos', () => {
  const m = composeMontage([solid(10, 8, [255, 0, 0]), solid(10, 4, [0, 255, 0])], [0, 1], 4);
  expect([m.width, m.height]).toEqual([24, 8]);
  expect(pixelAt(m, 16, 0)).toEqual([255, 255, 255, 255]);
  expect(pixelAt(m, 16, 7)).toEqual([255, 255, 255, 255]);
  expect(pixelAt(m, 16, 3)).toEqual([0, 255, 0, 255]);
});
it('sin gapPx deja 20 px de separación', () => {
  const m = composeMontage([solid(10, 8, [255, 0, 0]), solid(10, 8, [0, 255, 0])], [0, 1]);
  expect([m.width, m.height]).toEqual([40, 8]);
});
