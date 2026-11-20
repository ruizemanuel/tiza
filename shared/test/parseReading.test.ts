// shared/test/parseReading.test.ts
import { expect, it } from 'vitest';
import { parseReading, type Reading } from '../src/index';

const cloud: Reading = {
  readerId: 'cloud:boxes_view',
  kind: 'boxes_view',
  source: 'IN_CLOUD',
  model: 'gemini-3.5-flash-lite',
  raw: '48',
  ms: 812,
  at: 1763650000000,
};
const nano: Reading = { readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: 'gemini-nano', raw: '7', at: 3 };
const teacher: Reading = { readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw: '', mark: 'illegible', at: 5 };

it('un objeto válido vuelve igual, sin campos extra', () => {
  expect(parseReading({ ...cloud, box: 2, extra: 'x' })).toStrictEqual(cloud);
  expect(parseReading(nano)).toStrictEqual(nano);
  expect(parseReading(teacher)).toStrictEqual(teacher);
});

it('acepta cada rol con su kind, y las lecturas grabadas en los roles de máquina', () => {
  const ok: Reading[] = [
    { ...nano, source: 'RECORDED' },
    { ...nano, readerId: 'nano:boxes_view', kind: 'boxes_view' },
    { ...cloud, readerId: 'cloud:boxes_view_reversed', model: 'gemini-3.1-flash-lite', source: 'RECORDED' },
    { ...cloud, readerId: 'cloud:arbiter', kind: 'arbiter' },
  ];
  for (const r of ok) expect(parseReading(r), r.readerId).toStrictEqual(r);
});

it.each([NaN, Infinity, -Infinity, '1763650000000', undefined])('at %s → null', (at) => {
  expect(parseReading({ ...cloud, at })).toBeNull();
});

it.each(['cloud:gemini-3.8-flash:boxes_view', 'nano', 'Teacher', undefined])('rol desconocido %s → null', (readerId) => {
  expect(parseReading({ ...cloud, readerId })).toBeNull();
});

it('rol y kind que no se corresponden → null', () => {
  expect(parseReading({ ...nano, kind: 'boxes_view' })).toBeNull();
  expect(parseReading({ ...cloud, readerId: 'cloud:arbiter' })).toBeNull();
  expect(parseReading({ ...teacher, kind: 'arbiter' })).toBeNull();
});

it('fuente no admitida para el rol → null', () => {
  expect(parseReading({ ...cloud, source: 'ON_DEVICE' })).toBeNull();
  expect(parseReading({ ...nano, source: 'IN_CLOUD' })).toBeNull();
  expect(parseReading({ ...teacher, source: 'RECORDED' })).toBeNull();
  expect(parseReading({ ...cloud, source: 'TEACHER' })).toBeNull();
});

it('model vacío o ausente, ms negativo o marca distinta de illegible → null', () => {
  expect(parseReading({ ...cloud, model: '' })).toBeNull();
  expect(parseReading({ ...cloud, model: '  ' })).toBeNull();
  expect(parseReading({ ...cloud, model: undefined })).toBeNull();
  expect(parseReading({ ...cloud, ms: -1 })).toBeNull();
  expect(parseReading({ ...cloud, ms: NaN })).toBeNull();
  expect(parseReading({ ...teacher, mark: 'blank' })).toBeNull();
  expect(parseReading({ ...teacher, mark: null })).toBeNull();
});

it('un modelo de nube es un id simple: minúsculas, dígitos, punto, guion y guion bajo, sin espacios', () => {
  expect(parseReading({ ...cloud, model: 'gemini-3.5-flash-lite ' })).toBeNull();
  expect(parseReading({ ...cloud, model: ' gemini-3.5-flash-lite' })).toBeNull();
  expect(parseReading({ ...cloud, model: 'Gemini-3.5-flash-lite' })).toBeNull();
  expect(parseReading({ ...cloud, model: '-gemini' })).toBeNull();
  expect(parseReading({ ...cloud, model: 'models/gemini-3.5-flash-lite' })).toBeNull();
  expect(parseReading({ ...cloud, model: 'gemini-3.5-flash-lite' })).toStrictEqual(cloud);
  expect(parseReading({ ...cloud, model: 'gemini_x.1' })).toStrictEqual({ ...cloud, model: 'gemini_x.1' });
});

it('modelo que no corresponde al rol → null', () => {
  expect(parseReading({ ...cloud, model: 'gemini-nano' })).toBeNull();
  expect(parseReading({ ...cloud, model: 'teacher' })).toBeNull();
  expect(parseReading({ ...nano, model: 'gemini-3.5-flash-lite' })).toBeNull();
  expect(parseReading({ ...teacher, model: 'gemini-nano' })).toBeNull();
});

it('lo que no es una lectura → null', () => {
  for (const json of [null, undefined, 'x', 48, [], [cloud]]) expect(parseReading(json)).toBeNull();
  expect(parseReading({ ...cloud, raw: 48 })).toBeNull();
  expect(parseReading({ ...cloud, raw: undefined })).toBeNull();
});
