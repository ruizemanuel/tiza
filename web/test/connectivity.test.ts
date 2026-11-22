import { describe, expect, it, vi } from 'vitest';
import { PROBE_URL, createConnectivity, isNetworkError, isNetworkFailure, probeDelay, probeServer } from '../src/data/connectivity';
import type { ConnectivityDeps } from '../src/data/connectivity';

/** Un temporizador falso: anota cada espera pedida y la prueba la corre cuando quiere. */
function fakeSchedule() {
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const schedule: ConnectivityDeps['schedule'] = (run, ms) => {
    const timer = { run, ms, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  const live = () => timers.filter((t) => !t.cancelled);
  /** Corre la espera pendiente (tiene que haber una sola) y deja que la sonda termine. */
  const fire = async () => {
    const pending = live();
    expect(pending).toHaveLength(1);
    pending[0].cancelled = true;
    pending[0].run();
    for (let i = 0; i < 3; i++) await Promise.resolve();
  };
  return { schedule, timers, live, fire };
}

function setup(over: Partial<ConnectivityDeps> = {}) {
  const clock = fakeSchedule();
  const nav = { online: true };
  const probes: boolean[] = [];
  let answer = false;
  const events = new EventTarget();
  const conn = createConnectivity({
    navigatorOnline: () => nav.online,
    probe: async () => {
      probes.push(answer);
      return answer;
    },
    schedule: clock.schedule,
    events,
    ...over,
  });
  const notices = vi.fn();
  conn.subscribe(notices);
  return { conn, clock, nav, probes, events, notices, answer: (a: boolean) => (answer = a) };
}

describe('la conexión de la app', () => {
  it('sin nada que la contradiga, es la de navigator.onLine', () => {
    const h = setup();
    expect(h.conn.online()).toBe(true);
    h.nav.online = false;
    expect(h.conn.online()).toBe(false);
    expect(h.clock.timers).toHaveLength(0);
  });

  it('una falla de red la apaga aunque navigator.onLine siga en true, avisa una vez y programa la sonda a los 15 s', () => {
    const h = setup();
    h.conn.unreachable();
    h.conn.unreachable();
    expect(h.conn.online()).toBe(false);
    expect(h.notices).toHaveBeenCalledTimes(1);
    expect(h.clock.timers.map((t) => t.ms)).toEqual([15_000]);
  });

  it('la sonda que no llega espera cada vez el doble, hasta 60 s; la que llega la vuelve a encender y no programa más', async () => {
    const h = setup();
    h.conn.unreachable();
    await h.clock.fire();
    await h.clock.fire();
    await h.clock.fire();
    await h.clock.fire();
    expect(h.clock.timers.map((t) => t.ms)).toEqual([15_000, 30_000, 60_000, 60_000, 60_000]);
    expect(h.conn.online()).toBe(false);
    h.answer(true);
    await h.clock.fire();
    expect(h.probes).toEqual([false, false, false, false, true]);
    expect(h.conn.online()).toBe(true);
    expect(h.clock.live()).toHaveLength(0);
    expect(h.notices).toHaveBeenCalledTimes(2);
    // Otro corte empieza de nuevo a los 15 s.
    h.conn.unreachable();
    expect(h.clock.live().map((t) => t.ms)).toEqual([15_000]);
  });

  it('una llamada que llegó al servidor la vuelve a encender y cancela la sonda', () => {
    const h = setup();
    h.conn.unreachable();
    h.conn.reached();
    expect(h.conn.online()).toBe(true);
    expect(h.clock.live()).toHaveLength(0);
    expect(h.notices).toHaveBeenCalledTimes(2);
    h.conn.reached();
    expect(h.notices).toHaveBeenCalledTimes(2);
  });

  it('el evento online la vuelve a encender; offline solo avisa', () => {
    const h = setup();
    h.conn.unreachable();
    h.nav.online = false;
    h.events.dispatchEvent(new Event('offline'));
    expect(h.notices).toHaveBeenCalledTimes(2);
    expect(h.conn.online()).toBe(false);
    h.nav.online = true;
    h.events.dispatchEvent(new Event('online'));
    expect(h.conn.online()).toBe(true);
    expect(h.clock.live()).toHaveLength(0);
    expect(h.notices).toHaveBeenCalledTimes(3);
  });

  it('la respuesta de una sonda que llega después de otra señal no cambia nada', async () => {
    let release: (reached: boolean) => void = () => {};
    const h = setup({ probe: () => new Promise<boolean>((resolve) => (release = resolve)) });
    h.conn.unreachable();
    const [timer] = h.clock.live();
    timer.cancelled = true;
    timer.run();
    h.conn.reached();
    release(false);
    for (let i = 0; i < 3; i++) await Promise.resolve();
    expect(h.conn.online()).toBe(true);
    expect(h.clock.live()).toHaveLength(0);
  });

  it('con navigator.onLine en false no sondea: espera al evento online o a la próxima vuelta', async () => {
    const h = setup();
    h.conn.unreachable();
    h.nav.online = false;
    await h.clock.fire();
    expect(h.probes).toEqual([]);
    expect(h.clock.live().map((t) => t.ms)).toEqual([30_000]);
  });

  describe('confirmUnreachable: una falla que parece de red cuenta como corte solo si la sonda no llega', () => {
    it('la sonda no llega: true, la sesión queda sin conexión y la sonda con espera arranca a los 15 s', async () => {
      const h = setup();
      expect(await h.conn.confirmUnreachable()).toBe(true);
      expect(h.probes).toEqual([false]);
      expect(h.conn.online()).toBe(false);
      expect(h.notices).toHaveBeenCalledTimes(1);
      expect(h.clock.live().map((t) => t.ms)).toEqual([15_000]);
    });

    it('la sonda llega: false, y nada cambia', async () => {
      const h = setup();
      h.answer(true);
      expect(await h.conn.confirmUnreachable()).toBe(false);
      expect(h.probes).toEqual([true]);
      expect(h.conn.online()).toBe(true);
      expect(h.notices).not.toHaveBeenCalled();
      expect(h.clock.timers).toHaveLength(0);
    });

    it('ya sin conexión, o con navigator.onLine en false: true sin sondear', async () => {
      const h = setup();
      h.conn.unreachable();
      expect(await h.conn.confirmUnreachable()).toBe(true);
      expect(h.probes).toEqual([]);
      const g = setup();
      g.nav.online = false;
      expect(await g.conn.confirmUnreachable()).toBe(true);
      expect(g.probes).toEqual([]);
    });
  });

  it('quien deja de escuchar no recibe más avisos', () => {
    const h = setup();
    const other = vi.fn();
    const stop = h.conn.subscribe(other);
    stop();
    h.conn.unreachable();
    expect(other).not.toHaveBeenCalled();
    expect(h.notices).toHaveBeenCalledTimes(1);
  });

  it('las esperas de la sonda: 15 s, 30 s y después 60 s', () => {
    expect([0, 1, 2, 3, 10].map(probeDelay)).toEqual([15_000, 30_000, 60_000, 60_000, 60_000]);
  });
});

describe('probeServer', () => {
  it('pide la configuración de Hosting sin caché; cualquier respuesta HTTP, también un 404, es que hay conexión', async () => {
    const fetcher = vi.fn(async () => new Response('no existe', { status: 404 }));
    expect(await probeServer(fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(PROBE_URL, expect.objectContaining({ cache: 'no-store' }));
    expect(PROBE_URL).toBe('/__/firebase/init.json');
  });

  it('un TypeError (la red no responde) es que no hay conexión', async () => {
    expect(await probeServer(async () => Promise.reject(new TypeError('Failed to fetch')))).toBe(false);
  });
});

describe('las fallas de red', () => {
  it.each([
    'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/...: Failed to fetch (AI/fetch-error)',
    'NetworkError when attempting to fetch resource.',
    'Load failed',
    'Firebase: Error (auth/network-request-failed).',
    'AppCheck: Fetch failed (appCheck/fetch-network-error).',
    'Failed to get document because the client is offline.',
  ])('"%s" es de la red', (detail) => {
    expect(isNetworkFailure(detail)).toBe(true);
  });

  it.each(['model overloaded', '[429 Too Many Requests] PerDay', 'deadline exceeded', 'on-device call timed out after 120 s', 'unavailable'])(
    '"%s" no es de la red',
    (detail) => {
      expect(isNetworkFailure(detail)).toBe(false);
    },
  );

  it('un error de Firestore con código unavailable es de la red; otro código, no', () => {
    expect(isNetworkError(Object.assign(new Error('Could not reach Cloud Firestore backend.'), { code: 'unavailable' }))).toBe(true);
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))).toBe(false);
    expect(isNetworkError('texto')).toBe(false);
  });
});
