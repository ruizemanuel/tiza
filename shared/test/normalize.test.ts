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
  it('nunca hace coincidir dos inválidos', () => {
    const a = normalizeAnswer('word', 'gato negro');
    expect(sameReading(a, a)).toBe(false);
  });
  it('coincide en blanco con blanco y valor con el mismo valor', () => {
    expect(sameReading({ kind: 'blank' }, { kind: 'blank' })).toBe(true);
    expect(sameReading(normalizeAnswer('decimal', '3,25'), normalizeAnswer('decimal', '3.25'))).toBe(true);
    expect(sameReading({ kind: 'blank' }, normalizeAnswer('integer', '7'))).toBe(false);
  });
});

describe('matchesKey', () => {
  const strict = { acceptEquivalentFractions: false };
  const loose = { acceptEquivalentFractions: true };
  it('no simplifica salvo que se pida', () => {
    expect(matchesKey('fraction', '2/4', '1/2', strict)).toBe(false);
    expect(matchesKey('fraction', '2/4', '1/2', loose)).toBe(true);
    expect(matchesKey('fraction', '1 1/2', '3/2', loose)).toBe(true);
    expect(matchesKey('fraction', '2', '4/2', loose)).toBe(true);
  });
  it('compara canónicos en los demás tipos', () => {
    expect(matchesKey('integer', '7', '7', strict)).toBe(true);
    expect(matchesKey('word', 'gato', 'pato', strict)).toBe(false);
  });
});
