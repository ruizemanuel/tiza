// shared/test/consensus.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/consensus.json';
import { resolveBox } from '../src/index';

describe('resolveBox', () => {
  it.each(vectors)('$name', (v) => {
    expect(resolveBox(v.type as never, v.readings as never, v.policy)).toEqual(v.expect);
  });
  it.each(vectors)('$name, con el arreglo invertido', (v) => {
    const reversed = [...v.readings].reverse();
    expect(resolveBox(v.type as never, reversed as never, v.policy)).toEqual(v.expect);
  });
  it('no modifica el arreglo de lecturas', () => {
    const v = vectors[21]; // #22, cuatro lecturas
    const frozen = Object.freeze([...v.readings].reverse());
    expect(resolveBox(v.type as never, frozen as never, v.policy)).toEqual(v.expect);
  });
});
