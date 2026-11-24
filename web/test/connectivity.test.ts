import { describe, expect, it, vi } from 'vitest';
import { PROBE_URL, createConnectivity, isNetworkError, isNetworkFailure, probeDelay, probeServer } from '../src/data/connectivity';
import type { ConnectivityDeps } from '../src/data/connectivity';

/** A fake timer: it records each wait requested and the test runs it when it wants. */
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
  /** Runs the pending wait (there must be exactly one) and lets the probe finish. */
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

describe('app connection', () => {
  it('with nothing contradicting it, it is navigator.onLine', () => {
    const h = setup();
    expect(h.conn.online()).toBe(true);
    h.nav.online = false;
    expect(h.conn.online()).toBe(false);
    expect(h.clock.timers).toHaveLength(0);
  });

  it('a network failure turns it off even if navigator.onLine stays true, warns once and schedules the probe at 15 s', () => {
    const h = setup();
    h.conn.unreachable();
    h.conn.unreachable();
    expect(h.conn.online()).toBe(false);
    expect(h.notices).toHaveBeenCalledTimes(1);
    expect(h.clock.timers.map((t) => t.ms)).toEqual([15_000]);
  });

  it('a probe that does not reach waits twice as long each time, up to 60 s; one that reaches turns it back on and schedules no more', async () => {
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
    // Another outage starts again at 15 s.
    h.conn.unreachable();
    expect(h.clock.live().map((t) => t.ms)).toEqual([15_000]);
  });

  it('a call that reached the server turns it back on and cancels the probe', () => {
    const h = setup();
    h.conn.unreachable();
    h.conn.reached();
    expect(h.conn.online()).toBe(true);
    expect(h.clock.live()).toHaveLength(0);
    expect(h.notices).toHaveBeenCalledTimes(2);
    h.conn.reached();
    expect(h.notices).toHaveBeenCalledTimes(2);
  });

  it('the online event turns it back on; offline only warns', () => {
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

  it('the answer of a probe that arrives after another signal changes nothing', async () => {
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

  it('with navigator.onLine false it does not probe: it waits for the online event or the next round', async () => {
    const h = setup();
    h.conn.unreachable();
    h.nav.online = false;
    await h.clock.fire();
    expect(h.probes).toEqual([]);
    expect(h.clock.live().map((t) => t.ms)).toEqual([30_000]);
  });

  describe('confirmUnreachable: a failure that looks like a network one counts as an outage only if the probe does not reach', () => {
    it('the probe does not reach: true, the session goes offline and the probe with a wait starts at 15 s', async () => {
      const h = setup();
      expect(await h.conn.confirmUnreachable()).toBe(true);
      expect(h.probes).toEqual([false]);
      expect(h.conn.online()).toBe(false);
      expect(h.notices).toHaveBeenCalledTimes(1);
      expect(h.clock.live().map((t) => t.ms)).toEqual([15_000]);
    });

    it('the probe reaches: false, and nothing changes', async () => {
      const h = setup();
      h.answer(true);
      expect(await h.conn.confirmUnreachable()).toBe(false);
      expect(h.probes).toEqual([true]);
      expect(h.conn.online()).toBe(true);
      expect(h.notices).not.toHaveBeenCalled();
      expect(h.clock.timers).toHaveLength(0);
    });

    it('already offline, or with navigator.onLine false: true without probing', async () => {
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

  it('whoever stops listening gets no more notices', () => {
    const h = setup();
    const other = vi.fn();
    const stop = h.conn.subscribe(other);
    stop();
    h.conn.unreachable();
    expect(other).not.toHaveBeenCalled();
    expect(h.notices).toHaveBeenCalledTimes(1);
  });

  it('the probe waits: 15 s, 30 s and then 60 s', () => {
    expect([0, 1, 2, 3, 10].map(probeDelay)).toEqual([15_000, 30_000, 60_000, 60_000, 60_000]);
  });
});

describe('probeServer', () => {
  it('requests the Hosting config without cache; any HTTP response, even a 404, means there is a connection', async () => {
    const fetcher = vi.fn(async () => new Response('does not exist', { status: 404 }));
    expect(await probeServer(fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(PROBE_URL, expect.objectContaining({ cache: 'no-store' }));
    expect(PROBE_URL).toBe('/__/firebase/init.json');
  });

  it('a TypeError (the network does not answer) means there is no connection', async () => {
    expect(await probeServer(async () => Promise.reject(new TypeError('Failed to fetch')))).toBe(false);
  });
});

describe('network failures', () => {
  it.each([
    'AI: Error fetching from https://firebasevertexai.googleapis.com/v1beta/...: Failed to fetch (AI/fetch-error)',
    'NetworkError when attempting to fetch resource.',
    'Load failed',
    'Firebase: Error (auth/network-request-failed).',
    'AppCheck: Fetch failed (appCheck/fetch-network-error).',
    'Failed to get document because the client is offline.',
  ])('"%s" is a network failure', (detail) => {
    expect(isNetworkFailure(detail)).toBe(true);
  });

  it.each(['model overloaded', '[429 Too Many Requests] PerDay', 'deadline exceeded', 'on-device call timed out after 120 s', 'unavailable'])(
    '"%s" is not a network failure',
    (detail) => {
      expect(isNetworkFailure(detail)).toBe(false);
    },
  );

  it('a Firestore error with code unavailable is a network one; another code is not', () => {
    expect(isNetworkError(Object.assign(new Error('Could not reach Cloud Firestore backend.'), { code: 'unavailable' }))).toBe(true);
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))).toBe(false);
    expect(isNetworkError('text')).toBe(false);
  });
});
