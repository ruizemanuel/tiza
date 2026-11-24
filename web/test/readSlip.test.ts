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

it('local recipe: one reading per box and one from the view, all on the device and with gemini-nano', async () => {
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
it('cloud recipe: each reading with its role and the requested model, and the second view is un-reversed', async () => {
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
it('the reader identifiers are the roles', () => {
  expect(READER_IDS).toEqual({
    localPerBox: 'nano:per_box',
    localView: 'nano:boxes_view',
    cloudA: 'cloud:boxes_view',
    cloudB: 'cloud:boxes_view_reversed',
    arbiter: 'cloud:arbiter',
  });
});
it('the cloud recipe uses the chosen models', async () => {
  const calls: ModelCall[] = [];
  const chosen = { readerA: 'gemini-4-hydrogen', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.8-flash' };
  const c = scripted((call) => { calls.push(call); return '{"answers":[{"box":1,"text":"48"},{"box":2,"text":"A"}]}'; });
  const r = await readSlip(c, 'cloud', slip, chosen);
  expect(calls.map((x) => x.cloudModel)).toEqual(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  expect(r.byBox.get(1)!.map((x) => [x.readerId, x.model]))
    .toEqual([['cloud:boxes_view', 'gemini-4-hydrogen'], ['cloud:boxes_view_reversed', 'gemini-3.5-flash-lite']]);
});
it('a failed call leaves no readings, not even blank ones, and its failure carries role and model', async () => {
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
it('a repeated box invalidates the whole view response', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":1,"text":"9"}]}'));
  const r = await readSlip(c, 'local', slip, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.stringContaining('repeated'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('a box out of range invalidates the whole view response', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":0,"text":"7"},{"box":1,"text":"9"}]}'));
  const r = await readSlip(c, 'local', slip, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.stringContaining('outside 1..2'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('a box greater than n invalidates the whole view response', async () => {
  const c = scripted((_call, i) => (i < 3 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":4,"text":"9"}]}'));
  const r = await readSlip(c, 'local', three, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.stringContaining('outside 1..3'), ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(r.failures[0].detail).toContain('"7"');
  expect(r.failures[0].detail).toContain('"9"');
});
it('a view that answers only some boxes leaves the others without a reading and is not a failure', async () => {
  const c = scripted((_call, i) => (i < 3 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"}]}'));
  const r = await readSlip(c, 'local', three, models);
  const fromView = (n: number) => r.byBox.get(n)!.filter((x) => x.readerId === READER_IDS.localView).map((x) => x.raw);
  expect([fromView(1), fromView(2), fromView(3)]).toEqual([['7'], [], []]);
  expect(r.failures.some((f) => f.readerId === READER_IDS.localView)).toBe(false);
});
it('a malformed entry invalidates the whole view response', async () => {
  const c = scripted((_call, i) => (i < 2 ? '{"text":"7"}' : '{"answers":[{"box":1,"text":"7"},{"box":2,"text":8}]}'));
  const r = await readSlip(c, 'local', slip, models);
  expect([...r.byBox.values()].flat().some((x) => x.readerId === READER_IDS.localView)).toBe(false);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localView, model: 'gemini-nano', failure: 'bad_json', detail: expect.any(String), ms: expect.any(Number), at: expect.any(Number) },
  ]);
});
it('a failure of a single-box call carries its number, its model, its duration and its time', async () => {
  const c = scripted((_call, i) => (i === 1 ? new Error('boom') : i === 0 ? '{"text":"7"}' : '{"answers":[]}'));
  const r = await readSlip(c, 'local', slip, models, () => 1234);
  expect(r.failures).toEqual([
    { readerId: READER_IDS.localPerBox, model: 'gemini-nano', failure: 'model_error', detail: 'boom', ms: expect.any(Number), at: 1234, box: 2 },
  ]);
  expect(r.failures[0].ms).toBeGreaterThanOrEqual(0);
  expect(r.byBox.get(2)).toEqual([]);
});
it('readView with nano:boxes_view goes through the device, and with cloud:boxes_view through the cloud with its model; both read boxesView', async () => {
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
it('readView with cloud:boxes_view_reversed maps the entry box: k to box n + 1 − k', async () => {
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
it('readPerBox with boxes: [2] makes a single call, on the device and with the crop of that box', async () => {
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
it('the arbiter reads through the cloud with the chosen model and returns its failure with the box and the model', async () => {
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
