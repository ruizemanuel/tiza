import { expect, it } from 'vitest';
import { balancedGroups, runBench, type BenchSlip } from '../src/lab/runBench';
import type { ModelCall, ModelClient } from '../src/ai/modelClient';
import { CLOUD_MODELS } from '../src/ai/runTask';
import { MODEL_CHOICES } from '../src/lab/benchRecord';

const blob = new Blob(['x']);
const benchSlip = (sheet: string, index: number, ids: [string, string]): BenchSlip => ({
  sheet,
  index,
  boxes: [{ id: ids[0], expected: '7', type: 'integer' }, { id: ids[1], expected: 'A', type: 'choice' }],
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
// Receta local: casillero 1 = "7" en las dos lecturas; casillero 2 = "A" por casillero y "B" en la vista.
const localReply = (call: ModelCall) => {
  if (call.userText.startsWith('This image shows')) return '{"answers":[{"box":1,"text":"7"},{"box":2,"text":"B"}]}';
  return call.route === 'cloud' ? '{"text":"A"}' : call.userText.includes('capital letter') ? '{"text":"A"}' : '{"text":"7"}';
};

it('sin desempate no llama al árbitro y deja la disputa', async () => {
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
it('con desempate llama al árbitro solo en la disputa y vuelve a resolver', async () => {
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
it('las fallas llevan hoja, tira y casillero', async () => {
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
it('pausa entre tiras, no antes de la primera, y avisa cada tira terminada', async () => {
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
it('un árbitro que falla deja su falla con el casillero, la disputa y la llamada contada', async () => {
  const { client } = scripted((call) => (call.route === 'cloud' ? new Error('quota') : localReply(call)));
  const r = await runBench(client, [benchSlip('sheet1', 2, ['B06', 'B07'])], { recipe: 'local', arbiter: true, models: CLOUD_MODELS, pauseS: 0 });
  expect(r.failures).toEqual([
    { sheet: 'sheet1', slip: 2, slipBoxIds: ['B06', 'B07'], boxId: 'B07', readerId: 'cloud:arbiter', model: 'gemini-3.5-flash-lite', failure: 'model_error',
      detail: 'quota', ms: expect.any(Number), at: expect.any(Number), box: 2 },
  ]);
  expect(r.rows.map((x) => x.state.status)).toEqual(['accepted', 'disputed']);
  expect(r.calls).toBe(4);
});
it('la pausa va también antes de cada llamada al árbitro', async () => {
  const events: string[] = [];
  // Las dos lecturas discrepan en los dos casilleros: por casillero "7" y "A", en la vista "9" y "B".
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
it('reparte los casilleros en tiras equilibradas, las más grandes primero y en orden', () => {
  const sizes = (n: number) => balancedGroups(Array.from({ length: n }, (_, i) => i), 5).map((g) => g.length);
  expect(sizes(21)).toEqual([5, 4, 4, 4, 4]);
  expect(sizes(5)).toEqual([5]);
  expect(sizes(6)).toEqual([3, 3]);
  expect(sizes(11)).toEqual([4, 4, 3]);
  expect(balancedGroups(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 5)).toEqual([['a', 'b', 'c', 'd'], ['e', 'f', 'g']]);
  expect(balancedGroups([], 5)).toEqual([]);
});

it('los selectores de modelos de los bancos ofrecen el par del producto y los extras opcionales', () => {
  expect(MODEL_CHOICES).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  // El par del 20 nov, con las vistas intercambiadas el 21 nov: lectura A con la vista, lectura B con la vista invertida. El árbitro es provisional (plan 2).
  expect(CLOUD_MODELS).toEqual({ readerA: 'gemini-3.1-flash-lite', readerB: 'gemini-3.5-flash-lite', arbiter: 'gemini-3.5-flash-lite' });
});
