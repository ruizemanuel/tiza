// web/test/readSlip.test.ts
import { expect, it } from 'vitest';
import { READER_IDS, arbitrateBox, readPerBox, readSlip, readView } from '../src/ai/readSlip';
import type { ModelCall, ModelClient } from '../src/ai/modelClient';

const view = new Blob(['view']);
const reversed = new Blob(['reversed']);
const slip = { language: 'es' as const, boxesView: view, boxesViewReversed: reversed,
  boxes: [{ n: 1, type: 'integer' as const, image: new Blob(['box 1']) }, { n: 2, type: 'choice' as const, image: new Blob(['box 2']) }] };
const three = { ...slip, boxes: [...slip.boxes, { n: 3, type: 'integer' as const, image: new Blob(['box 3']) }] };
const models = { readerA: 'gemini-3.5-flash-lite', readerB: 'gemini-3.1-flash-lite', arbiter: 'gemini-3.5-flash-lite' };
const scripted = (reply: (call: ModelCall, i: number) => string | Error): ModelClient => {
  let i = 0;
  return { initDeviceModel: async () => {}, generate: async (call) => {
    const r = reply(call, i++);
    if (r instanceof Error) throw r;
    return { text: r, source: call.route === 'on_device' ? 'ON_DEVICE' : 'IN_CLOUD' };
  } };
};

it('receta local: una lectura por casillero y una de la vista, todas en el dispositivo y con gemini-nano', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call, i) => { calls.push(call);
    return i < 2 ? JSON.stringify({ text: ['48', 'A'][i] }) : '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"B"}]}'; });
  const r = await readSlip(c, 'local', slip, models, () => 1000);
  expect(calls.map((x) => x.route)).toEqual(['on_device', 'on_device', 'on_device']);
  expect(r.byBox.get(1)).toEqual([
    { readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: 'gemini-nano', raw: '48', ms: expect.any(Number), at: 1000 },
    { readerId: 'nano:boxes_view', kind: 'boxes_view', source: 'ON_DEVICE', model: 'gemini-nano', raw: '48', ms: expect.any(Number), at: 1000 },
  ]);
  expect(r.byBox.get(2)!.map((x) => x.raw)).toEqual(['A', 'B']);
  expect(r.failures).toEqual([]);
});
it('receta de nube: cada lectura con su rol y el modelo pedido, y la segunda vista se desinvierte', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call, i) => { calls.push(call);
    return i === 0 ? '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"A"}]}' : '{"answers":[{"box":1,"text":"A"},{"box":2,"text":"48"}]}'; });
  const r = await readSlip(c, 'cloud', slip, models);
  expect(calls.map((x) => [x.route, x.cloudModel])).toEqual([['cloud', 'gemini-3.5-flash-lite'], ['cloud', 'gemini-3.1-flash-lite']]);
  expect(calls[0].image).toBe(view);
  expect(calls[1].image).toBe(reversed);
  expect(calls[1].userText).toContain('Box 1: The box contains one capital letter');
  expect(r.byBox.get(1)!.map((x) => [x.readerId, x.kind, x.source, x.model, x.raw])).toEqual([
    ['cloud:boxes_view', 'boxes_view', 'IN_CLOUD', 'gemini-3.5-flash-lite', '48'],
    ['cloud:boxes_view_reversed', 'boxes_view', 'IN_CLOUD', 'gemini-3.1-flash-lite', '48'],
  ]);
  expect(r.byBox.get(2)!.map((x) => x.raw)).toEqual(['A', 'A']);
});
it('los identificadores de lector son los roles', () => {
  expect(READER_IDS).toEqual({
    localPerBox: 'nano:per_box',
    localView: 'nano:boxes_view',
    cloudA: 'cloud:boxes_view',
    cloudB: 'cloud:boxes_view_reversed',
    arbiter: 'cloud:arbiter',
  });
});
it('la receta de nube usa los modelos elegidos', async () => {
  const calls: ModelCall[] = [];
  const chosen = { readerA: 'gemini-4-hydrogen', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.8-flash' };
  const c = scripted((call) => { calls.push(call); return '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"A"}]}'; });
  const r = await readSlip(c, 'cloud', slip, chosen);
  expect(calls.map((x) => x.cloudModel)).toEqual(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  expect(r.byBox.get(1)!.map((x) => [x.readerId, x.model]))
    .toEqual([['cloud:boxes_view', 'gemini-4-hydrogen'], ['cloud:boxes_view_reversed', 'gemini-3.5-flash-lite']]);
});
it('una llamada fallida no deja lecturas, ni siquiera en blanco, y su falla lleva rol y modelo', async () => {
  const local = await readSlip(scripted((_call, i) => (i === 2 ? new Error('boom') : JSON.stringify({ text: '7' }))), 'local', slip, models);
  expect(local.byBox.get(1)!.map((x) => x.readerId)).toEqual([READER_IDS.localPerBox]);
  expect(local.failures).toEqual([
    { readerId: 'nano:boxes_view', model: 'gemini-nano', failure: 'model_error', detail: 'boom', ms: expect.any(Number), at: expect.any(Number) },
  ]);
  const cloud = await readView(scripted(() => new Error('quota')), 'cloud:boxes_view_reversed', slip, 'gemini-3.1-flash-lite', () => 7);
  expect(cloud.readings.size).toBe(0);
  expect(cloud.failures).toEqual([
    { readerId: 'cloud:boxes_view_reversed', model: 'gemini-3.1-flash-lite', failure: 'model_error', detail: 'quota', ms: expect.any(Number), at: 7 },
  ]);
});
it('un casillero repetido invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":1,"text":"9"}]}'));
  const r = await readSlip(c, 'local', slip, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.stringContaining('repetido'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('un casillero fuera de rango invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":0,"text":"7"},{"box":1,"text":"9"}]}'));
  const r = await readSlip(c, 'local', slip, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.stringContaining('fuera de 1..2'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('un casillero mayor que n invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 3 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":4,"text":"9"}]}'));
  const r = await readSlip(c, 'local', three, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.stringContaining('fuera de 1..3'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('una vista que responde solo algunos casilleros deja sin lectura a los demás y no es una falla', async () => {
  const c = scripted((_call, i) => (i < 3 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"}]}'));
  const r = await readSlip(c, 'local', three, models);
  const fromView = (n: number) => r.byBox.get(n)!.filter((x) => x.readerId === READER_IDS.localView).map((x) => x.raw);
  expect([fromView(1), fromView(2), fromView(3)]).toEqual([['7'], [], []]);
  expect(r.failures.some((f) => f.readerId === READER_IDS.localView)).toBe(false);
});
it('una entrada mal formada invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":2,"text":8}]}'));
  const r = await readSlip(c, 'local', slip, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.any(String), ms: expect.any(Number), at: expect.any(Number) },
  ]);
});
it('una falla de una llamada de un solo casillero lleva su número, su modelo, su tiempo y su hora', async () => {
  const c = scripted((_call, i) => (i === 1 ? new Error('boom') : i === 0 ? '{"text":"7"}' : '{"answers":[]}'));
  const r = await readSlip(c, 'local', slip, models, () => 1234);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localPerBox, model: 'gemini-nano', failure: 'model_error', detail: 'boom', ms: expect.any(Number), at: 1234, box: 2 },
  ]);
  expect(r.failures[0].ms).toBeGreaterThanOrEqual(0);
  expect(r.byBox.get(2)).toEqual([]);
});
it('readView con nano:boxes_view va por el dispositivo, y con cloud:boxes_view por la nube con su modelo; las dos leen boxesView', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call) => { calls.push(call); return '{"answers":[{"box":1,"text":"48"}]}'; });
  const local = await readView(c, 'nano:boxes_view', slip, null, () => 3);
  const cloud = await readView(c, 'cloud:boxes_view', slip, 'gemini-3.5-flash-lite', () => 4);
  expect(calls.map((x) => [x.route, x.cloudModel])).toEqual([['on_device', undefined], ['cloud', 'gemini-3.5-flash-lite']]);
  expect(calls.every((x) => x.image === view)).toBe(true);
  expect(local.readings.get(1)).toEqual(
    { readerId: 'nano:boxes_view', kind: 'boxes_view', source: 'ON_DEVICE', model: 'gemini-nano', raw: '48', ms: expect.any(Number), at: 3 });
  expect(cloud.readings.get(1)).toEqual(
    { readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw: '48', ms: expect.any(Number), at: 4 });
});
it('readView con cloud:boxes_view_reversed lleva la entrada box: k al casillero n + 1 − k', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call) => { calls.push(call); return '{"answers":[{"box":1,"text":"30"},{"box":2,"text":"B"},{"box":3,"text":"10"}]}'; });
  const r = await readView(c, 'cloud:boxes_view_reversed', three, 'gemini-3.1-flash-lite', () => 7);
  expect(calls.map((x) => [x.route, x.cloudModel])).toEqual([['cloud', 'gemini-3.1-flash-lite']]);
  expect(calls[0].image).toBe(reversed);
  expect([...r.readings].map(([n, x]) => [n, x.raw])).toEqual([[3, '30'], [2, 'B'], [1, '10']]);
  expect(r.readings.get(3)).toEqual(
    { readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.1-flash-lite', raw: '30', ms: expect.any(Number), at: 7 });
  expect(r.failures).toEqual([]);
});
it('readPerBox con boxes: [2] hace una sola llamada, en el dispositivo y con el recorte de ese casillero', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call) => { calls.push(call); return '{"text":"A"}'; });
  const r = await readPerBox(c, slip, [2], () => 9);
  expect(calls.map((x) => x.route)).toEqual(['on_device']);
  expect(calls[0].image).toBe(slip.boxes[1].image);
  expect([...r.readings.keys()]).toEqual([2]);
  expect(r.readings.get(2)).toEqual(
    { readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: 'gemini-nano', raw: 'A', ms: expect.any(Number), at: 9 });
  expect(r.failures).toEqual([]);
});
it('el árbitro lee por la nube con el modelo elegido y devuelve su falla con el casillero y el modelo', async () => {
  const calls: ModelCall[] = [];
  const ok = await arbitrateBox(scripted((call) => { calls.push(call); return '{"text":"48"}'; }), slip.boxes[0], 'es', 'gemini-4-hydrogen', () => 5);
  expect(calls.map((x) => [x.route, x.cloudModel])).toEqual([['cloud', 'gemini-4-hydrogen']]);
  expect(calls[0].image).toBe(slip.boxes[0].image);
  expect(ok).toEqual({ ok: true, reading:
    { readerId: 'cloud:arbiter', kind: 'arbiter', source: 'IN_CLOUD', model: 'gemini-4-hydrogen', raw: '48', ms: expect.any(Number), at: 5 } });
  const bad = await arbitrateBox(scripted(() => '{"text":7}'), slip.boxes[1], 'es', 'gemini-3.5-flash-lite');
  expect(bad).toEqual({ ok: false, failure: { readerId: 'cloud:arbiter', model: 'gemini-3.5-flash-lite', failure: 'bad_json', detail: expect.any(String),
    ms: expect.any(Number), at: expect.any(Number), box: 2 } });
});
