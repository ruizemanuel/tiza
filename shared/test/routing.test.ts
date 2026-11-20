// shared/test/routing.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/routing.json';
import { chooseRecipe, imagesToCloud } from '../src/index';

describe('chooseRecipe', () => {
  it.each(vectors)('$name', (v) => {
    expect(chooseRecipe(v.input as never)).toEqual(v.expect);
  });
});

describe('imagesToCloud', () => {
  it.each([
    ['devices_only', true, false],
    ['auto', true, true],
    ['cloud', true, true],
    ['devices_only', false, false],
    ['auto', false, false],
    ['cloud', false, false],
  ] as const)('%s con el interruptor en %s: %s', (preference, cloudImagesEnabled, expected) => {
    expect(imagesToCloud({ preference, cloudImagesEnabled })).toBe(expected);
  });
});
