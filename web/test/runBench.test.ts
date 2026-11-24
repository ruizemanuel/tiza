import { expect, it } from 'vitest';
import { balancedGroups, runBench, type BenchSlip } from '../src/lab/runBench';
import type { ModelCall, ModelClient } from '../src/ai/modelClient';
import { CLOUD_MODELS } from '../src/ai/runTask';
import { MODEL_CHOICES } from '../src/lab/benchRecord';

const blob = new Blob(['x']);
const benchSlip = (sheet: string, index: number, ids: [string, string], cropFlags = [false, false]): BenchSlip => ({
  sheet,
  index,
  boxes: [{ id: ids[0], expected: '7', type: 'integer' }, { id: ids[1], expected: 'A', type: 'choice' }],
  cropFlags,
  toRead: { language: 'es', boxesView: blob, boxesViewReversed: blob,
    boxes: [{ n: 1, type: 'integer', image: blob }, { n: 2, type: 'choice', image: blob }] },
});
const scripted = (reply: (call: ModelCall, i: number) => string | Error) => {
  const calls: ModelCall[] = [];
  const client: ModelClient = { initDeviceModel: async () => {}, generate: async (call) => {
    const r = reply(call, calls.push(call) - 1);
    if (r instanceof Error) throw r;
    return { text: r, source: call.route === 'on_device' ? 'ON_DEVICE' : 'IN_CLOUD' };
  } };
  return { client, calls };
};
// Local recipe: box 1 = "7" in both readings; box 2 = "A" per box and "B" in the view.
const localReply = (call: ModelCall) => {
  if (call.userText.startsWith('This image shows')) return '{"answers":[{"box":1,"text":"7"},{"box":2,"text":"B"}]}';
  return call.route === 'cloud' ? '{"text":"A"}' : call.userText.includes('capital letter') ? '{"text":"A"}' : '{"text":"7"}';
};

it('without tiebreak it does not call the arbiter and leaves the dispute', async () => {
  const { client, calls } = scripted(localReply);
  const r = await runBench(client, [benchSlip('sheet1', 1, ['B01', 'B12'])],
    { recipe: 'local', arbiter: false, models: CLOUD_MODELS, pauseS: 0 });
  expect(calls.map((c) => c.route)).toEqual(['on_device', 'on_device', 'on_device']);
  expect(r.calls).toBe(3);
  expect(r.rows.map((x) => [x.sheet, x.boxId, x.expected, x.state.status])).toEqual([
    ['sheet1', 'B01', '7', 'accepted'],
    ['sheet1', 'B12', 'A', 'disputed'],
  ]);
});
it('with tiebreak it calls the arbiter only on the dispute and resolves again', async () => {
  const { client, calls } = scripted(localReply);
  const models = { ...CLOUD_MODELS, arbiter: 'gemini-4-hydrogen' };
  const r = await runBench(client, [benchSlip('sheet1', 1, ['B01', 'B12'])], { recipe: 'local', arbiter: true, models, pauseS: 0 });
  expect(calls.map((c) => [c.route, c.route === 'cloud' ? c.cloudModel : ''])).toEqual(
    [['on_device', ''], ['on_device', ''], ['on_device', ''], ['cloud', 'gemini-4-hydrogen']]);
  expect(r.calls).toBe(4);
  expect(r.rows[1].state).toMatchObject({ status: 'arbitrated', value: 'A' });
  expect(r.rows[1].readings.map((x) => [x.readerId, x.model])).toEqual(
    [['nano:per_box', 'gemini-nano'], ['nano:boxes_view', 'gemini-nano'], ['cloud:arbiter', 'gemini-4-hydrogen']]);
});
it('failures carry sheet, slip and box', async () => {
  const { client } = scripted((call, i) => (i === 1 || call.route === 'cloud' ? new Error(`boom ${i}`) : localReply(call)));
  const r = await runBench(client, [benchSlip('sheet2', 3, ['B17', 'B18'])], { recipe: 'local', arbiter: true, models: CLOUD_MODELS, pauseS: 0 });
  expect(r.failures).toEqual([
    { sheet: 'sheet2', slip: 3, slipBoxIds: ['B17', 'B18'], boxId: 'B18', readerId: 'nano:per_box', model: 'gemini-nano', failure: 'model_error', detail: 'boom 1',
      ms: expect.any(Number), at: expect.any(Number), box: 2 },
  ]);
  const view = scripted((call) => (call.userText.startsWith('This image shows') ? new Error('down') : localReply(call)));
  const v = await runBench(view.client, [benchSlip('sheet2', 3, ['B17', 'B18'])], { recipe: 'local', arbiter: true, models: CLOUD_MODELS, pauseS: 0 });
  expect(v.failures).toEqual([
    { sheet: 'sheet2', slip: 3, slipBoxIds: ['B17', 'B18'], readerId: 'nano:boxes_view', model: 'gemini-nano', failure: 'model_error', detail: 'down',
      ms: expect.any(Number), at: expect.any(Number) },
  ]);
  expect(v.rows.map((x) => x.state.status)).toEqual(['pending', 'pending']);
});
it('pause between slips, not before the first one, and reports each finished slip', async () => {
  const { client } = scripted(() => '{"answers":[]}');
  const events: string[] = [];
  const r = await runBench(client, [benchSlip('sheet1', 1, ['B01', 'B02']), benchSlip('sheet1', 2, ['B03', 'B04'])], {
    recipe: 'cloud', arbiter: false, models: CLOUD_MODELS, pauseS: 13,
    sleep: async (ms) => { events.push(`sleep ${ms}`); },
    onSlipDone: (partial) => events.push(`done ${partial.rows.length} rows, ${partial.calls} calls`),
  });
  expect(events).toEqual(['done 2 rows, 2 calls', 'sleep 13000', 'done 4 rows, 4 calls']);
  expect(r.calls).toBe(4);
});
it('an arbiter that fails leaves its failure with the box, the dispute and the call counted', async () => {
  const { client } = scripted((call) => (call.route === 'cloud' ? new Error('quota') : localReply(call)));
  const r = await runBench(client, [benchSlip('sheet1', 2, ['B06', 'B07'])], { recipe: 'local', arbiter: true, models: CLOUD_MODELS, pauseS: 0 });
  expect(r.failures).toEqual([
    { sheet: 'sheet1', slip: 2, slipBoxIds: ['B06', 'B07'], boxId: 'B07', readerId: 'cloud:arbiter', model: 'gemini-3.5-flash-lite', failure: 'model_error',
      detail: 'quota', ms: expect.any(Number), at: expect.any(Number), box: 2 },
  ]);
  expect(r.rows.map((x) => x.state.status)).toEqual(['accepted', 'disputed']);
  expect(r.calls).toBe(4);
});
it('the pause also goes before each arbiter call', async () => {
  const events: string[] = [];
  // The two readings disagree on both boxes: per box "7" and "A", in the view "9" and "B".
  const { client } = scripted((call) => {
    events.push(`call ${call.route}`);
    if (call.userText.startsWith('This image shows')) return '{"answers":[{"box":1,"text":"9"},{"box":2,"text":"B"}]}';
    return localReply(call);
  });
  const r = await runBench(client, [benchSlip('sheet1', 1, ['B01', 'B12'])], {
    recipe: 'local', arbiter: true, models: CLOUD_MODELS, pauseS: 13,
    sleep: async (ms) => { events.push(`sleep ${ms}`); },
  });
  expect(events).toEqual(['call on_device', 'call on_device', 'call on_device', 'sleep 13000', 'call cloud', 'sleep 13000', 'call cloud']);
  expect(r.calls).toBe(5);
});
it('with cropFlags, a flagged box whose readings agree goes to review', async () => {
  const { client } = scripted(localReply);
  const r = await runBench(client, [benchSlip('sheet1', 1, ['B01', 'B12'], [true, false])],
    { recipe: 'local', arbiter: false, models: CLOUD_MODELS, pauseS: 0 });
  expect(r.rows.map((x) => [x.boxId, x.state.status, x.state.reason])).toEqual([
    ['B01', 'needs_review', 'crop_flagged'],
    ['B12', 'disputed', 'disagree'],
  ]);
  expect(r.rows[0].state.candidates).toEqual(['7']);
});
it('skip skips the given sheets without calling the model', async () => {
  const { client, calls } = scripted(localReply);
  const events: string[] = [];
  const r = await runBench(client, [benchSlip('a.jpg', 1, ['B01', 'B02']), benchSlip('b.jpg', 1, ['B03', 'B04'])], {
    recipe: 'local', arbiter: false, models: CLOUD_MODELS, pauseS: 13, skip: new Set(['a.jpg']),
    sleep: async (ms) => { events.push(`sleep ${ms}`); },
    onProgress: (text) => events.push(text),
  });
  expect(calls).toHaveLength(3);
  expect(r.rows.map((x) => `${x.sheet} ${x.boxId}`)).toEqual(['b.jpg B03', 'b.jpg B04']);
  expect(r.calls).toBe(3);
  expect(r.stopped).toBeNull();
  // Without a pause: the sheet that is read is the first one.
  expect(events).toEqual(['Reading slip 1/1 (b.jpg, slip 1)…']);
});
const TIMEOUT = 'on-device call timed out after 120 s';
it("three consecutive Nano timeouts cut the run short with stopped: 'device_timeouts'", async () => {
  // Nano calls in order: a (0, 1, 2), b (3, 4, 5), c (6, 7…). Nano stops responding at the view of b.
  const { client, calls } = scripted((call, i) => (i >= 5 ? new Error(TIMEOUT) : localReply(call)));
  const reported: string[] = [];
  const slips = ['a', 'b', 'c', 'd'].map((sheet) => benchSlip(sheet, 1, ['B01', 'B02']));
  const r = await runBench(client, slips, {
    recipe: 'local', arbiter: false, models: CLOUD_MODELS, pauseS: 0,
    onSlipDone: (p) => reported.push(`${p.rows.map((x) => x.sheet).join('')} ${p.stopped}`),
  });
  // The third timeout is the second box of c: the view of c is no longer sent, and d is not read.
  expect(calls).toHaveLength(8);
  expect(r.stopped).toBe('device_timeouts');
  // b and c have timeouts of the streak: they do not stay, and when continued they are read again.
  expect(r.rows.map((x) => x.sheet)).toEqual(['a', 'a']);
  expect(r.failures).toEqual([]);
  expect(r.calls).toBe(3);
  expect(reported).toEqual(['aa null', 'aabb null']);

  // With stopAfterDeviceTimeouts: 1, it cuts at the first one, and b does not stay.
  const once = scripted((call, i) => (i === 5 ? new Error(TIMEOUT) : localReply(call)));
  const r1 = await runBench(once.client, slips, { recipe: 'local', arbiter: false, models: CLOUD_MODELS, pauseS: 0, stopAfterDeviceTimeouts: 1 });
  expect(once.calls).toHaveLength(6);
  expect(r1).toMatchObject({ stopped: 'device_timeouts', calls: 3 });
  expect(r1.rows.map((x) => x.sheet)).toEqual(['a', 'a']);
});
it('a timeout followed by a success does not cut the run short', async () => {
  // Nano times out on call 1, and on 3 and 4 (two in a row); the rest respond.
  const { client } = scripted((call, i) => ([1, 3, 4].includes(i) ? new Error(TIMEOUT) : localReply(call)));
  const r = await runBench(client, [benchSlip('a', 1, ['B01', 'B02']), benchSlip('b', 1, ['B03', 'B04'])],
    { recipe: 'local', arbiter: false, models: CLOUD_MODELS, pauseS: 0 });
  expect(r.stopped).toBeNull();
  expect(r.rows.map((x) => x.sheet)).toEqual(['a', 'a', 'b', 'b']);
  expect(r.failures.map((f) => [f.sheet, f.readerId, f.box, f.detail])).toEqual([
    ['a', 'nano:per_box', 2, TIMEOUT],
    ['b', 'nano:per_box', 1, TIMEOUT],
    ['b', 'nano:per_box', 2, TIMEOUT],
  ]);
});
it('splits the boxes into balanced slips, the largest first and in order', () => {
  const sizes = (n: number) => balancedGroups(Array.from({ length: n }, (_, i) => i), 5).map((g) => g.length);
  expect(sizes(21)).toEqual([5, 4, 4, 4, 4]);
  expect(sizes(5)).toEqual([5]);
  expect(sizes(6)).toEqual([3, 3]);
  expect(sizes(11)).toEqual([4, 4, 3]);
  expect(balancedGroups(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 5)).toEqual([['a', 'b', 'c', 'd'], ['e', 'f', 'g']]);
  expect(balancedGroups([], 5)).toEqual([]);
});

it('the model selectors of the benches offer the product pair and the optional extras', () => {
  expect(MODEL_CHOICES).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  // The 20 Nov pair, with the views swapped on 21 Nov: reading A with the view, reading B with the reversed view. The arbiter is provisional (plan 2).
  expect(CLOUD_MODELS).toEqual({ readerA: 'gemini-3.1-flash-lite', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.5-flash-lite' });
});
