// shared/test/consensus.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/consensus.json';
import { NO_CONTEXT, primaryReadings, resolveBox } from '../src/index';

it('NO_CONTEXT is frozen: nobody changes the default context for everyone', () => {
  expect(Object.isFrozen(NO_CONTEXT)).toBe(true);
  expect(NO_CONTEXT).toEqual({ cropFlagged: false, retriesExhausted: false });
});

describe('resolveBox', () => {
  it.each(vectors)('$name', (v) => {
    expect(resolveBox(v.type as never, v.readings as never, v.policy, v.ctx)).toEqual(v.expect);
  });
  it.each(vectors)('$name, with the array reversed', (v) => {
    const reversed = [...v.readings].reverse();
    expect(resolveBox(v.type as never, reversed as never, v.policy, v.ctx)).toEqual(v.expect);
  });
  it.each(vectors)('$name, with the array frozen', (v) => {
    const frozen = Object.freeze(v.readings.map((r) => Object.freeze({ ...r })));
    expect(resolveBox(v.type as never, frozen as never, v.policy, v.ctx)).toEqual(v.expect);
  });
});

describe('improper fraction without a whole part (24 Nov): N/D with N of two digits or more and N ≥ D', () => {
  const policy = { arbiterAutoAccept: false };
  /** The two readings of the cloud recipe, from different models, with the same text. */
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
    ['081/2', '81/2'], // the canonical has no leading zeros
    ['81 / 2', '81/2'],
  ])('%s: to review with improper_fraction', (raw, canonical) => {
    expect(resolveBox('fraction', cloudPair(raw) as never, policy)).toEqual({
      status: 'needs_review', value: null, blank: false, illegible: false, candidates: [canonical], resolvedBy: null, reason: 'improper_fraction',
    });
  });

  it.each([
    ['7/4', '7/4'], // one-digit numerator
    ['4/4', '4/4'],
    ['3/2', '3/2'],
    ['1/2', '1/2'],
    ['8 1/2', '8 1/2'], // has a whole part
    ['3/4', '3/4'],
    ['12/25', '12/25'], // N < D
    ['5', '5'], // an integer
    ['15', '15'],
    ['01/2', '1/2'],
  ])('%s: is accepted', (raw, canonical) => {
    expect(resolveBox('fraction', cloudPair(raw) as never, policy)).toMatchObject({ status: 'accepted', value: canonical, reason: null });
  });

  it('never for a blank, an invalid reading or outside `fraction`', () => {
    expect(resolveBox('fraction', cloudPair('') as never, policy)).toMatchObject({ status: 'blank', reason: null });
    expect(resolveBox('fraction', cloudPair('81/0') as never, policy)).toMatchObject({ status: 'disputed', reason: 'disagree' });
    expect(resolveBox('integer', cloudPair('81') as never, policy)).toMatchObject({ status: 'accepted', value: '81' });
    expect(resolveBox('decimal', cloudPair('81') as never, policy)).toMatchObject({ status: 'accepted', value: '81' });
  });
});

describe('primaryReadings', () => {
  const vector = (n: number) => vectors[n - 1];

  it('returns the allowed pair that resolveBox compares, in total order', () => {
    const v = vector(54); // c 48 with 3.5, c 48 with 3.1, d 48 with 3.5: the pair is the second c with the d
    expect(primaryReadings(v.readings as never)).toEqual([v.readings[1], v.readings[2]]);
    expect(primaryReadings([...v.readings].reverse() as never)).toEqual([v.readings[1], v.readings[2]]);
    const retry = vector(38); // c and d with 3.5, and then d with 3.1: the pair is c with the d of 3.1
    expect(primaryReadings(retry.readings as never)).toEqual([retry.readings[0], retry.readings[2]]);
  });
  it('without an allowed pair, the first reading of each role', () => {
    const v = vector(36); // c and d with the same model
    expect(primaryReadings(v.readings as never)).toEqual(v.readings);
  });
  it('with a single role, its first reading; without primary readings, none', () => {
    expect(primaryReadings(vector(56).readings as never)).toEqual([vector(56).readings[0]]);
    expect(primaryReadings(vector(25).readings as never)).toEqual([vector(25).readings[0]]); // p and the arbiter
    expect(primaryReadings(vector(49).readings as never)).toEqual([]);
  });
});
