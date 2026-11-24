// shared/test/normalize.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/normalize.json';
import { matchesKey, normalizeAnswer, sameReading } from '../src/index';

describe('normalizeAnswer', () => {
  it.each(vectors)('$type $raw', (v) => {
    expect(normalizeAnswer(v.type as never, v.raw)).toEqual(v.expect);
  });
});

describe('sameReading', () => {
  it('never makes two invalids match', () => {
    const a = normalizeAnswer('word', 'gato negro');
    expect(sameReading(a, a)).toBe(false);
  });
  it('matches blank with blank and a value with the same value', () => {
    expect(sameReading({ kind: 'blank' }, { kind: 'blank' })).toBe(true);
    expect(sameReading(normalizeAnswer('decimal', '3,25'), normalizeAnswer('decimal', '3.25'))).toBe(true);
    expect(sameReading({ kind: 'blank' }, normalizeAnswer('integer', '7'))).toBe(false);
  });
});

describe('matchesKey', () => {
  const strict = { acceptEquivalentFractions: false };
  const loose = { acceptEquivalentFractions: true };
  it('does not simplify unless asked', () => {
    expect(matchesKey('fraction', '2/4', '1/2', strict)).toBe(false);
    expect(matchesKey('fraction', '2/4', '1/2', loose)).toBe(true);
    expect(matchesKey('fraction', '1 1/2', '3/2', loose)).toBe(true);
    expect(matchesKey('fraction', '2', '4/2', loose)).toBe(true);
  });
  it('compares canonicals in the other types', () => {
    expect(matchesKey('integer', '7', '7', strict)).toBe(true);
    expect(matchesKey('word', 'gato', 'pato', strict)).toBe(false);
  });
});
