// web/test/readSlip.test.ts
import { expect, it } from 'vitest';
import { READER_IDS, arbitrateBox, readSlip } from '../src/ai/readSlip';
import type { ModelCall, ModelClient } from '../src/ai/modelClient';

const blob = new Blob(['x']);
const slip = { language: 'es' as const, boxesView: blob, boxesViewReversed: blob,
  boxes: [{ n: 1, type: 'integer' as const, image: blob }, { n: 2, type: 'choice' as const, image: blob }] };
const scripted = (reply: (call: ModelCall, i: number) => string | Error): ModelClient => {
  let i = 0;
  return { initDeviceModel: async () => {}, generate: async (call) => {
    const r = reply(call, i++);
    if (r instanceof Error) throw r;
    return { text: r, source: call.route === 'on_device' ? 'ON_DEVICE' : 'IN_CLOUD' };
  } };
};

it('receta local: una lectura por casillero y una de la vista, todas en el dispositivo', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call, i) => { calls.push(call);
    return i < 2 ? JSON.stringify({ text: ['48', 'A'][i] }) : '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"B"}]}'; });
  const r = await readSlip(c, 'local', slip, () => 1000);
  expect(calls.map((x) => x.route)).toEqual(['on_device', 'on_device', 'on_device']);
  expect(r.byBox.get(1)!.map((x) => [x.readerId, x.raw])).toEqual([[READER_IDS.localPerBox, '48'], [READER_IDS.localView, '48']]);
  expect(r.byBox.get(2)!.map((x) => x.raw)).toEqual(['A', 'B']);
  expect(r.failures).toEqual([]);
});
it('receta de nube: dos modelos, y la segunda vista se desinvierte', async () => {
  const calls: ModelCall[] = [];
  const c = scripted((call, i) => { calls.push(call);
    return i === 0 ? '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"A"}]}' : '{"answers":[{"box":1,"text":"A"},{"box":2,"text":"48"}]}'; });
  const r = await readSlip(c, 'cloud', slip);
  expect(calls.map((x) => x.cloudModel)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
  expect(calls[1].userText).toContain('Box 1: The box contains one capital letter');
  expect(r.byBox.get(1)!.map((x) => [x.readerId, x.raw])).toEqual([[READER_IDS.cloudA, '48'], [READER_IDS.cloudB, '48']]);
  expect(r.byBox.get(2)!.map((x) => x.raw)).toEqual(['A', 'A']);
});
it('los identificadores de lector de nube son los del par del producto', () => {
  expect(READER_IDS).toEqual({
    localPerBox: 'nano:per_box',
    localView: 'nano:boxes_view',
    cloudA: 'cloud:gemini-3.5-flash-lite:boxes_view',
    cloudB: 'cloud:gemini-3.1-flash-lite:boxes_view_reversed',
    arbiter: 'cloud:gemini-3.5-flash-lite:arbiter',
  });
});
it('una llamada fallida no deja lecturas, ni siquiera en blanco', async () => {
  const c = scripted((_call, i) => (i === 2 ? new Error('boom') : JSON.stringify({ text: '7' })));
  const r = await readSlip(c, 'local', slip);
  expect(r.byBox.get(1)!.map((x) => x.readerId)).toEqual([READER_IDS.localPerBox]);
  expect(r.failures).toEqual([{ readerId: READER_IDS.localView, failure: 'model_error', detail: 'boom', ms: expect.any(Number), at: expect.any(Number) }]);
});
it('un casillero repetido invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":1,"text":"9"}]}'));
  const r = await readSlip(c, 'local', slip);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, failure: 'bad_json', detail: expect.stringContaining('repetido'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('un casillero fuera de rango invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":0,"text":"7"},{"box":1,"text":"9"}]}'));
  const r = await readSlip(c, 'local', slip);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, failure: 'bad_json', detail: expect.stringContaining('fuera de 1..2'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('un casillero mayor que n invalida toda la respuesta de la vista', async () => {
  const three = { ...slip, boxes: [...slip.boxes, { n: 3, type: 'integer' as const, image: blob }] };
  const c = scripted((_call, i) => (i < 3 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":4,"text":"9"}]}'));
  const r = await readSlip(c, 'local', three);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, failure: 'bad_json', detail: expect.stringContaining('fuera de 1..3'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('una vista que responde solo algunos casilleros deja sin lectura a los demás y no es una falla', async () => {
  const three = { ...slip, boxes: [...slip.boxes, { n: 3, type: 'integer' as const, image: blob }] };
  const c = scripted((_call, i) => (i < 3 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"}]}'));
  const r = await readSlip(c, 'local', three);
  const view = (n: number) => r.byBox.get(n)!.filter((x) => x.readerId === READER_IDS.localView).map((x) => x.raw);
  expect([view(1), view(2), view(3)]).toEqual([['7'], [], []]);
  expect(r.failures.some((f) => f.readerId === READER_IDS.localView)).toBe(false);
});
it('una entrada mal formada invalida toda la respuesta de la vista', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":2,"text":8}]}'));
  const r = await readSlip(c, 'local', slip);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([{ readerId: READER_IDS.localView, failure: 'bad_json', detail: expect.any(String), ms: expect.any(Number), at: expect.any(Number) }]);
});
it('una falla de una llamada de un solo casillero lleva su número, su tiempo y su hora', async () => {
  const c = scripted((_call, i) => (i === 1 ? new Error('boom') : i === 0 ? '{"text":"7"}' : '{"answers":[]}'));
  const r = await readSlip(c, 'local', slip, () => 1234);
  expect(r.failures).toEqual([{ readerId: READER_IDS.localPerBox, failure: 'model_error', detail: 'boom', ms: expect.any(Number), at: 1234, box: 2 }]);
  expect(r.failures[0].ms).toBeGreaterThanOrEqual(0);
  expect(r.byBox.get(2)).toEqual([]);
});
it('el árbitro lee por la nube y devuelve su falla con el casillero', async () => {
  const calls: ModelCall[] = [];
  const ok = await arbitrateBox(scripted((call) => { calls.push(call); return '{"text":"48"}'; }), slip.boxes[0], 'es', () => 5);
  expect(calls.map((x) => [x.route, x.cloudModel])).toEqual([['cloud', 'gemini-3.5-flash-lite']]);
  expect(ok).toEqual({ ok: true, reading: expect.objectContaining({ readerId: READER_IDS.arbiter, kind: 'arbiter', source: 'IN_CLOUD', raw: '48', at: 5 }) });
  const bad = await arbitrateBox(scripted(() => '{"text":7}'), slip.boxes[1], 'es');
  expect(bad).toEqual({ ok: false, failure: { readerId: READER_IDS.arbiter, failure: 'bad_json', detail: expect.any(String), ms: expect.any(Number), at: expect.any(Number), box: 2 } });
});
it('la receta de nube usa los modelos elegidos', async () => {
  const calls: ModelCall[] = [];
  const models = { readerA: 'gemini-4-hydrogen', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.8-flash' };
  const c = scripted((call) => { calls.push(call); return '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"A"}]}'; });
  const r = await readSlip(c, 'cloud', slip, undefined, models);
  expect(calls.map((x) => x.cloudModel)).toEqual(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  expect(r.byBox.get(1)!.map((x) => x.readerId))
    .toEqual(['cloud:gemini-4-hydrogen:boxes_view', 'cloud:gemini-3.5-flash-lite:boxes_view_reversed']);
});
it('el árbitro usa el modelo elegido', async () => {
  const calls: ModelCall[] = [];
  const models = { readerA: 'gemini-3.8-flash', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-4-hydrogen' };
  const r = await arbitrateBox(scripted((call) => { calls.push(call); return '{"text":"48"}'; }), slip.boxes[0], 'es', undefined, models);
  expect(calls.map((x) => x.cloudModel)).toEqual(['gemini-4-hydrogen']);
  expect(r).toEqual({ ok: true, reading: expect.objectContaining({ readerId: 'cloud:gemini-4-hydrogen:arbiter' }) });
});
