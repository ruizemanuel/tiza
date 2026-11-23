import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelCall, ModelResponse } from '../src/ai/modelClient';
import { DEMO_LIMIT_DETAIL } from '../src/ai/modelClient';
import { runTask } from '../src/ai/runTask';
import { runTextTask } from '../src/ai/textTask';
import { isOnline, markReachable } from '../src/data/connectivity';
import { CONFIG_DEFAULTS } from '../src/data/remoteConfig';

/*
 * Una tarea de modelo desde una página (runWithAppClient) y el tope de la demo: con la cuenta anónima, cada llamada
 * que puede llegar a la nube se cuenta antes de salir. El motor de lectura cuenta las suyas por su cuenta (con su
 * almacén), así que acá no entra.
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

/** Un presupuesto que cuenta en memoria: la cuenta del día después de cada llamada. */
function budget(limit: number, start = 0) {
  let calls = start;
  const count = vi.fn(async () => ++calls);
  return { limit, count };
}

const onDeviceCall = { route: 'on_device', system: 's', userText: 'u', schema: {}, inputLanguages: ['en'] } as unknown as ModelCall;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  h.generate.mockReset();
  h.generate.mockResolvedValue({ text: 'no es JSON', source: 'IN_CLOUD' } satisfies ModelResponse);
  h.incrementUsage.mockReset();
  warn?.mockRestore();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
// La conexión de la página es una sola: lo que una prueba deja sin conexión, lo vuelve a encender.
afterEach(() => {
  markReachable();
  vi.unstubAllGlobals();
});

/** La sonda de la conexión (fetch de /__/firebase/init.json): llega al servidor o no. */
function probeReaches(reaches: boolean) {
  const fetcher = vi.fn(async () => (reaches ? new Response('{}') : Promise.reject(new TypeError('Failed to fetch'))));
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

describe('runWithAppClient y el tope de la demo', () => {
  it('sin presupuesto (con Google): la llamada sale sin contar', async () => {
    const r = await runWithAppClient('x', null, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.failure).toBe('bad_json');
  });

  it('con presupuesto: cada llamada que puede ir a la nube se cuenta antes de salir; las locales no', async () => {
    const b = budget(80);
    const order: string[] = [];
    b.count.mockImplementation(async () => {
      order.push('count');
      return 1;
    });
    h.generate.mockImplementation(async (call: ModelCall) => {
      order.push(`generate ${call.route}`);
      return { text: 'no es JSON', source: call.route === 'on_device' ? 'ON_DEVICE' : 'IN_CLOUD' };
    });
    await runWithAppClient('x', b, async (client) => {
      await client.generate(onDeviceCall);
      return runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] });
    });
    // `prefer_on_device` se cuenta aunque después responda el dispositivo: no se sabe antes.
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(order).toEqual(['generate on_device', 'count', 'generate cloud', 'count', 'generate prefer_on_device']);
  });

  it('pasado el tope: la llamada no sale, falla con model_error y DEMO_LIMIT_DETAIL, y el resto de la tarea no vuelve a contar', async () => {
    const b = budget(80, 80);
    const r = await runWithAppClient('x', b, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
    expect(h.generate).not.toHaveBeenCalled();
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, failure: 'model_error', detail: DEMO_LIMIT_DETAIL, tried: MODELS });
    expect(!r.ok && demoFailure(r)).toBe('demo_limit');
  });

  it('justo en el tope todavía sale', async () => {
    const b = budget(80, 79);
    await runWithAppClient('x', b, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(h.generate).toHaveBeenCalledTimes(1);
  });

  it('si no se puede contar (sin conexión): la llamada no sale y la falla dice que hace falta conexión', async () => {
    const b = budget(80);
    b.count.mockRejectedValue(new Error('Failed to get document because the client is offline.'));
    const r = await runWithAppClient('x', b, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
    expect(h.generate).not.toHaveBeenCalled();
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(false);
    expect(!r.ok && demoFailure(r)).toBe('demo_offline');
  });

  it('sin conexión: prefer_on_device sale sin contar (solo puede responder el dispositivo); cloud falla enseguida', async () => {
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

  it('con el modelo local listo en este equipo (deviceReady): prefer_on_device sale sin contar, aun pasado el tope; cloud se sigue contando (tarea 18, F7)', async () => {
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

  it('sin el modelo local listo (deviceReady false), prefer_on_device se cuenta como antes', async () => {
    const b = { ...budget(80, 80), deviceReady: false };
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(b.count).toHaveBeenCalledTimes(1);
    expect(h.generate).not.toHaveBeenCalled();
    expect(!r.ok && demoFailure(r)).toBe('demo_limit');
  });

  describe('una llamada prefer_on_device sin contar sale como on_device (D6)', () => {
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    const routes = () => h.generate.mock.calls.map(([call]) => (call as ModelCall).route);

    it('demo sin conexión: prefer_on_device sale como on_device y no se cuenta', async () => {
      vi.stubGlobal('navigator', { onLine: false });
      const b = budget(80);
      h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
      const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE' });
      expect(routes()).toEqual(['on_device']);
      expect(b.count).not.toHaveBeenCalled();
    });

    it('demo con el modelo local listo: prefer_on_device sale como on_device y no se cuenta', async () => {
      const b = { ...budget(80), deviceReady: true };
      h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
      const r = await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(r).toMatchObject({ ok: true, source: 'ON_DEVICE' });
      expect(routes()).toEqual(['on_device']);
      expect(b.count).not.toHaveBeenCalled();
    });

    it('contada (con conexión y sin el modelo local listo), sigue como prefer_on_device; sin presupuesto, también', async () => {
      const b = budget(80);
      await runWithAppClient('x', b, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      await runWithAppClient('x', null, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
      expect(b.count).toHaveBeenCalledTimes(1);
      expect(routes()).toEqual(['prefer_on_device', 'prefer_on_device']);
    });
  });

  it('demoFailure no confunde otras fallas', () => {
    expect(demoFailure({ ok: false, failure: 'model_error', detail: '[429] GenerateRequestsPerDayPerProjectPerModel-FreeTier', ms: 0 })).toBeNull();
    expect(demoFailure({ ok: false, failure: 'bad_json', detail: DEMO_LIMIT_DETAIL, ms: 0 })).toBeNull();
    expect(isDemoFailure('demo_limit')).toBe(true);
    expect(isDemoFailure('demo_offline')).toBe(true);
    expect(isDemoFailure('model_error')).toBe(false);
  });
});

describe('runWithAppClient y la conexión de la sesión', () => {
  it('una llamada de nube que falla por la red, con la sonda sin llegar, deja la sesión sin conexión; una que responde desde la nube la vuelve a encender', async () => {
    probeReaches(false);
    h.generate.mockRejectedValue(new TypeError('Failed to fetch'));
    const r = await runWithAppClient('x', null, (client) => runTextTask(client, 'generate_ticket', INPUT, MODELS, []));
    expect(!r.ok && r.failure).toBe('model_error');
    expect(isOnline()).toBe(false);

    // Una respuesta del dispositivo no dice nada de la red.
    h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'ON_DEVICE' } satisfies ModelResponse);
    const message = { language: 'en' as const, topic: 'Fractions', submitted: 10, total: 12, groups: [{ label: 'Ready', size: 10, mistake: false }] };
    await runWithAppClient('x', null, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(isOnline()).toBe(false);

    h.generate.mockResolvedValue({ text: JSON.stringify({ text: 'Dear families…' }), source: 'IN_CLOUD' } satisfies ModelResponse);
    await runWithAppClient('x', null, (client) => runTask(client, 'class_message', message, { route: 'prefer_on_device', cloudModel: MODELS[0] }));
    expect(isOnline()).toBe(true);
  });

  it('la misma falla con la sonda llegando al servidor (CORS, un endpoint bloqueado): la sesión sigue con conexión', async () => {
    const fetcher = probeReaches(true);
    h.generate.mockRejectedValue(new TypeError('Failed to fetch'));
    const r = await runWithAppClient('x', null, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(!r.ok && r.failure).toBe('model_error');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(isOnline()).toBe(true);
  });

  it('una cuenta de la demo que falla con Firestore unavailable, con la sonda sin llegar, también la deja sin conexión', async () => {
    probeReaches(false);
    const b = budget(80);
    b.count.mockRejectedValue(Object.assign(new Error('Could not reach Cloud Firestore backend.'), { code: 'unavailable' }));
    const r = await runWithAppClient('x', b, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(!r.ok && demoFailure(r)).toBe('demo_offline');
    expect(isOnline()).toBe(false);
  });

  it('otra falla del modelo no toca la conexión ni sondea', async () => {
    const fetcher = probeReaches(false);
    h.generate.mockRejectedValue(new Error('model overloaded'));
    await runWithAppClient('x', null, (client) => runTask(client, 'generate_ticket', INPUT, { route: 'cloud', cloudModel: MODELS[0] }));
    expect(isOnline()).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('demoBudget', () => {
  it('solo la cuenta anónima tiene tope: el de Remote Config, contado en el día local con incrementUsage', async () => {
    expect(demoBudget(null, CONFIG_DEFAULTS)).toBeNull();
    expect(demoBudget({ uid: 'g1', isAnonymous: false, displayName: 'Ema' }, CONFIG_DEFAULTS)).toBeNull();
    const b = demoBudget({ uid: 'anon', isAnonymous: true, displayName: null }, { ...CONFIG_DEFAULTS, demoDailyCallLimit: 12 });
    expect(b?.limit).toBe(12);
    // Sin decir lo contrario, el modelo local no está listo: prefer_on_device se cuenta.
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
