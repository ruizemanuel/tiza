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

describe('fracción impropia sin parte entera (24 nov): N/D con N de dos cifras o más y N ≥ D', () => {
  const policy = { arbiterAutoAccept: false };
  /** Las dos lecturas de la receta de nube, de modelos distintos, con el mismo texto. */
  const cloudPair = (raw: string) => [
    { readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.1-flash-lite', raw, at: 1 },
    { readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw, at: 2 },
  ];

  it.each([
    ['81/2', '81/2'],
    ['52/3', '52/3'],
    ['65/10', '65/10'],
    ['93/10', '93/10'],
    ['13/4', '13/4'],
    ['10/10', '10/10'],
    ['100/7', '100/7'],
    ['081/2', '81/2'], // el canónico no tiene ceros a la izquierda
    ['81 / 2', '81/2'],
  ])('%s: a revisión con improper_fraction', (raw, canonical) => {
    expect(resolveBox('fraction', cloudPair(raw) as never, policy)).toEqual({
      status: 'needs_review', value: null, blank: false, illegible: false, candidates: [canonical], resolvedBy: null, reason: 'improper_fraction',
    });
  });

  it.each([
    ['7/4', '7/4'], // numerador de una cifra
    ['4/4', '4/4'],
    ['3/2', '3/2'],
    ['1/2', '1/2'],
    ['8 1/2', '8 1/2'], // tiene parte entera
    ['3/4', '3/4'],
    ['12/25', '12/25'], // N < D
    ['5', '5'], // un entero
    ['15', '15'],
    ['01/2', '1/2'],
  ])('%s: se acepta', (raw, canonical) => {
    expect(resolveBox('fraction', cloudPair(raw) as never, policy)).toMatchObject({ status: 'accepted', value: canonical, reason: null });
  });

  it('nunca en blanco, con una lectura inválida ni fuera de `fraction`', () => {
    expect(resolveBox('fraction', cloudPair('') as never, policy)).toMatchObject({ status: 'blank', reason: null });
    expect(resolveBox('fraction', cloudPair('81/0') as never, policy)).toMatchObject({ status: 'disputed', reason: 'disagree' });
    expect(resolveBox('integer', cloudPair('81') as never, policy)).toMatchObject({ status: 'accepted', value: '81' });
    expect(resolveBox('decimal', cloudPair('81') as never, policy)).toMatchObject({ status: 'accepted', value: '81' });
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
