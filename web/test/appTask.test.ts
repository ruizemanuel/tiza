import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelCall, ModelResponse } from '../src/ai/modelClient';
import { DEMO_LIMIT_DETAIL } from '../src/ai/modelClient';
import { runTask } from '../src/ai/runTask';
import { runTextTask } from '../src/ai/textTask';
import { isOnline, markReachable } from '../src/data/connectivity';
import { CONFIG_DEFAULTS } from '../src/data/remoteConfig';

/*
 * A model task from a page (runWithAppClient) and the demo cap: with the anonymous account, every call that can reach
 * the cloud is counted before it goes out. The reading engine counts its own (with its own store), so it does not
 * come in here.
 */
const h = vi.hoisted(() => ({
  generate: vi.fn(),
  incrementUsage: vi.fn(),
}));
vi.mock('../src/ai/appClient', () => ({
  appModelClient: async () => ({ initDeviceModel: async () => {}, generate: h.generate }),
}));
vi.mock('../src/data/repo', async () => ({
  incrementUsage: h.incrementUsage,
  localDay: (await import('../src/data/codec')).localDay,
}));

const { demoBudget, demoFailure, isDemoFailure, runWithAppClient } = await import('../src/ai/appTask');

const INPUT = { topic: 'Fractions', grade: '5', language: 'en' as const, questionCount: 4 as const };
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

/** A budget that counts in memory: the day's count after each call. */
function budget(limit: number, start = 0) {
  let calls = start;
  const count = vi.fn(async () => ++calls);
  return { limit, count };
}

const onDeviceCall = { route: 'on_device', system: 's', userText: 'u', schema: {}, inputLanguages: ['en'] } as unknown as ModelCall;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.generate.mockReset();
  h.generate.mockResolvedValue({ text: 'not JSON', source: 'IN_CLOUD' } satisfies ModelResponse);
  h.incrementUsage.mockReset();
  warn?.mockRestore();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
// The page's connection is a single one: what a test leaves offline, it turns back on.
afterEach(() => {
  markReachable();
  vi.unstubAllGlobals();
});

/** The connection probe (fetch of /__/firebase/init.json): it reaches the server or it does not. */
function probeReaches(reaches: boolean) {
  const fetcher = vi.fn(async () => (reaches ? new Response('{}') : Promise.reject(new TypeError('Failed to fetch'))));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

describe('runWithAppClient and the demo cap', () => {
  it('without a budget (with Google): the call goes out uncounted', async () => {
    const r = await runWithAppClient('x', null, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.failure).toBe('bad_json');
  });

  it('with a budget: every call that can go to the cloud is counted before it goes out; local ones are not', async () => {
    const b = budget(80);
    const order: string[] = [];
    b.count.mockImplementation(async () => {
      order.push('count');
      return 1;
    });
    h.generate.mockImplementation(async (call: ModelCall) => {
      order.push(`generate ${call.route}`);
      return { text: 'not JSON', source: call.route === 'on_device' ? 'ON_DEVICE' : 'IN_CLOUD' };
    });
    await runWithAppClient('x', b, async (client) => {
      await client.generate(onDeviceCall);
      return runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] });
    });
    // `prefer_on_device` is counted even if the device answers afterwards: that is not known beforehand.
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(order).toEqual(['generate on_device', 'count', 'generate cloud', 'count', 'generate prefer_on_device']);
  });

  it('past the cap: the call does not go out, fails with model_error and DEMO_LIMIT_DETAIL, and the rest of the task does not count again', async () => {
    const b = budget(80, 80);
    const r = await runWithAppClient('x', b, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
    expect(h.generate).not.toHaveBeenCalled();
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: DEMO_LIMIT_DETAIL, tried: MODELS });
    expect(!r.ok && demoFailure(r)).toBe('demo_limit');
  });

  it('right at the cap it still goes out', async () => {
    const b = budget(80, 79);
    await runWithAppClient('x', b, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(h.generate).toHaveBeenCalledTimes(1);
  });

  it('if it cannot be counted (no connection): the call does not go out and the failure says a connection is needed', async () => {
    const b = budget(80);
    b.count.mockRejectedValue(new Error('Failed to get document because the client is offline.'));
    const r = await runWithAppClient('x', b, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
    expect(h.generate).not.toHaveBeenCalled();
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    expect(!r.ok && demoFailure(r)).toBe('demo_offline');
  });

  it('no connection: prefer_on_device goes out uncounted (only the device can answer); cloud fails right away', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    try {
      const b = budget(80, 80);
      h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
      const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
      const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE' });
      expect(h.generate).toHaveBeenCalledTimes(1);
      expect(b.count).not.toHaveBeenCalled();

      h.generate.mockClear();
      const cloud = await runWithAppClient('x', b, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
      expect(h.generate).not.toHaveBeenCalled();
      expect(b.count).not.toHaveBeenCalled();
      expect(!cloud.ok && demoFailure(cloud)).toBe('demo_offline');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('with the local model ready on this device (deviceReady): prefer_on_device goes out uncounted, even past the cap; cloud is still counted (task 18, F7)', async () => {
    const b = { ...budget(80, 80), deviceReady: true };
    h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE' });
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(b.count).not.toHaveBeenCalled();

    h.generate.mockClear();
    const cloud = await runWithAppClient('x', b, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(h.generate).not.toHaveBeenCalled();
    expect(!cloud.ok && demoFailure(cloud)).toBe('demo_limit');
  });

  it('without the local model ready (deviceReady false), prefer_on_device is counted as before', async () => {
    const b = { ...budget(80, 80), deviceReady: false };
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(h.generate).not.toHaveBeenCalled();
    expect(!r.ok && demoFailure(r)).toBe('demo_limit');
  });

  describe('an uncounted prefer_on_device call goes out as on_device (D6)', () => {
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    const routes = () => h.generate.mock.calls.map(([call]) => (call as ModelCall).route);

    it('demo with no connection: prefer_on_device goes out as on_device and is not counted', async () => {
      vi.stubGlobal('navigator', { onLine: false });
      const b = budget(80);
      h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
      const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE' });
      expect(routes()).toEqual(['on_device']);
      expect(b.count).not.toHaveBeenCalled();
    });

    it('demo with the local model ready: prefer_on_device goes out as on_device and is not counted', async () => {
      const b = { ...budget(80), deviceReady: true };
      h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
      const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE' });
      expect(routes()).toEqual(['on_device']);
      expect(b.count).not.toHaveBeenCalled();
    });

    it('counted (with a connection and without the local model ready), it stays prefer_on_device; without a budget, too', async () => {
      const b = budget(80);
      await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      await runWithAppClient('x', null, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(b.count).toHaveBeenCalledTimes(1);
      expect(routes()).toEqual(['prefer_on_device', 'prefer_on_device']);
    });
  });

  it('demoFailure does not mistake other failures', () => {
    expect(demoFailure({ ok: false, failure: 'model_error', detail: '[429] GenerateRequestsPerDayPerProjectPerModel-FreeTier', ms: 0 })).toBeNull();
    expect(demoFailure({ ok: false, failure: 'bad_json', detail: DEMO_LIMIT_DETAIL, ms: 0 })).toBeNull();
    expect(isDemoFailure('demo_limit')).toBe(true);
    expect(isDemoFailure('demo_offline')).toBe(true);
    expect(isDemoFailure('model_error')).toBe(false);
  });
});

describe('runWithAppClient and the session connection', () => {
  it('a cloud call that fails over the network, with the probe not reaching, leaves the session offline; one that answers from the cloud turns it back on', async () => {
    probeReaches(false);
    h.generate.mockRejectedValue(new TypeError('Failed to fetch'));
    const r = await runWithAppClient('x', null, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
    expect(!r.ok && r.failure).toBe('model_error');
    expect(isOnline()).toBe(false);

    // An answer from the device says nothing about the network.
    h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    await runWithAppClient('x', null, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(isOnline()).toBe(false);

    h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'IN_CLOUD' } satisfies ModelResponse);
    await runWithAppClient('x', null, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(isOnline()).toBe(true);
  });

  it('the same failure with the probe reaching the server (CORS, a blocked endpoint): the session stays online', async () => {
    const fetcher = probeReaches(true);
    h.generate.mockRejectedValue(new TypeError('Failed to fetch'));
    const r = await runWithAppClient('x', null, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(!r.ok && r.failure).toBe('model_error');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(isOnline()).toBe(true);
  });

  it('a demo count that fails with Firestore unavailable, with the probe not reaching, also leaves it offline', async () => {
    probeReaches(false);
    const b = budget(80);
    b.count.mockRejectedValue(Object.assign(new Error('Could not reach Cloud Firestore backend.'), { code: 'unavailable' }));
    const r = await runWithAppClient('x', b, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(!r.ok && demoFailure(r)).toBe('demo_offline');
    expect(isOnline()).toBe(false);
  });

  it('another model failure does not touch the connection or probe', async () => {
    const fetcher = probeReaches(false);
    h.generate.mockRejectedValue(new Error('model overloaded'));
    await runWithAppClient('x', null, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(isOnline()).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('demoBudget', () => {
  it('only the anonymous account has a cap: the one from Remote Config, counted on the local day with incrementUsage', async () => {
    expect(demoBudget(null, CONFIG_DEFAULTS)).toBeNull();
    expect(demoBudget({ uid: 'g1', isAnonymous: false, displayName: 'Ema' }, CONFIG_DEFAULTS)).toBeNull();
    const b = demoBudget({ uid: 'anon', isAnonymous: true, displayName: null }, { ...CONFIG_DEFAULTS, demoDailyCallLimit: 12 });
    expect(b?.limit).toBe(12);
    // Unless told otherwise, the local model is not ready: prefer_on_device is counted.
    expect(b?.deviceReady).toBe(false);
    expect(demoBudget({ uid: 'anon', isAnonymous: true, displayName: null }, CONFIG_DEFAULTS, true)?.deviceReady).toBe(true);
    h.incrementUsage.mockResolvedValue(5);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 21, 23, 30));
    try {
      expect(await b!.count()).toBe(5);
    } finally {
      vi.useRealTimers();
    }
    expect(h.incrementUsage).toHaveBeenCalledWith('anon', '2026-11-21');
  });
});
