// shared/test/consensus.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/consensus.json';
import { NO_CONTEXT, primaryReadings, resolveBox } from '../src/index';

it('NO_CONTEXT está congelado: nadie cambia el contexto por defecto de todos', () => {
  expect(Object.isFrozen(NO_CONTEXT)).toBe(true);
  expect(NO_CONTEXT).toEqual({ cropFlagged: false, retriesExhausted: false });
});

describe('resolveBox', () => {
  it.each(vectors)('$name', (v) => {
    expect(resolveBox(v.type as never, v.readings as never, v.policy, v.ctx)).toEqual(v.expect);
  });
  it.each(vectors)('$name, con el arreglo invertido', (v) => {
    const reversed = [...v.readings].reverse();
    expect(resolveBox(v.type as never, reversed as never, v.policy, v.ctx)).toEqual(v.expect);
  });
  it.each(vectors)('$name, con el arreglo congelado', (v) => {
    const frozen = Object.freeze(v.readings.map((r) => Object.freeze({ ...r })));
    expect(resolveBox(v.type as never, frozen as never, v.policy, v.ctx)).toEqual(v.expect);
  });
});

describe('primaryReadings', () => {
  const vector = (n: number) => vectors[n - 1];

  it('devuelve el par permitido que compara resolveBox, en orden total', () => {
    const v = vector(54); // c 48 con 3.5, c 48 con 3.1, d 48 con 3.5: el par es la segunda c con la d
    expect(primaryReadings(v.readings as never)).toEqual([v.readings[1], v.readings[2]]);
    expect(primaryReadings([...v.readings].reverse() as never)).toEqual([v.readings[1], v.readings[2]]);
    const retry = vector(38); // c y d con 3.5, y después d con 3.1: el par es c con la d de 3.1
    expect(primaryReadings(retry.readings as never)).toEqual([retry.readings[0], retry.readings[2]]);
  });
  it('sin par permitido, la primera lectura de cada rol', () => {
    const v = vector(36); // c y d con el mismo modelo
    expect(primaryReadings(v.readings as never)).toEqual(v.readings);
  });
  it('con un solo rol, su primera lectura; sin lecturas primarias, ninguna', () => {
    expect(primaryReadings(vector(56).readings as never)).toEqual([vector(56).readings[0]]);
    expect(primaryReadings(vector(25).readings as never)).toEqual([vector(25).readings[0]]); // p y el árbitro
    expect(primaryReadings(vector(49).readings as never)).toEqual([]);
  });
});
