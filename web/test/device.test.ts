// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceDoc } from '../src/data/schema';

/* The device heartbeat with the repository mocked: it only checks what it writes and when. */
const h = vi.hoisted(() => ({ upsert: vi.fn(async (_uid: string, _id: string, _doc: unknown) => {}) }));
vi.mock('../src/data/repo', () => ({ upsertDevice: h.upsert }));

const { HEARTBEAT_MS, startHeartbeat } = await import('../src/data/device');

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
}

const written = () => h.upsert.mock.calls.map(([, , doc]) => (doc as DeviceDoc).canReadLocal);

beforeEach(() => {
  vi.useFakeTimers();
  h.upsert.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
});

describe('startHeartbeat', () => {
  it('with the tab visible it writes right away and every HEARTBEAT_MS', () => {
    setVisibility('visible');
    const stop = startHeartbeat('u1', () => true);
    expect(written()).toEqual([true]);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(written()).toEqual([true, true]);
    stop();
  });

  it('with the tab hidden it does not write, except the first heartbeat with writeNow; the next ones wait until it is visible', () => {
    setVisibility('hidden');
    startHeartbeat('u1', () => true)();
    expect(written()).toEqual([]);

    const stop = startHeartbeat('u1', () => false, { writeNow: true });
    expect(written()).toEqual([false]);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(written()).toEqual([false]);
    setVisibility('visible');
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(written()).toEqual([false, false]);
    stop();
  });
});
