// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelClient } from '../src/ai/modelClient';
import { LOCAL_READING_FLAG, RESTORE_TIMEOUT_MS, enableLocalReading, localFailureCounter, restoreLocalReading } from '../src/app/reading/capability';

/** A client whose initDeviceModel does what the test says. */
function client(init: (onProgress?: (fraction: number) => void) => Promise<void> = async () => {}) {
  const initDeviceModel = vi.fn(init);
  const c: ModelClient = { initDeviceModel, generate: vi.fn() };
  return { client: c, initDeviceModel };
}

const flag = () => localStorage.getItem(LOCAL_READING_FLAG);

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('restoreLocalReading', () => {
  it('without the mark it does not call initDeviceModel: local reading stays off', async () => {
    const { client: c, initDeviceModel } = client();
    expect(await restoreLocalReading(c)).toBe('unavailable');
    expect(initDeviceModel).not.toHaveBeenCalled();
  });

  it('with the mark, it calls initDeviceModel and becomes ready', async () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const { client: c, initDeviceModel } = client();
    expect(await restoreLocalReading(c)).toBe('ready');
    expect(initDeviceModel).toHaveBeenCalledTimes(1);
  });

  it('with the mark, if initDeviceModel fails: unavailable, and the mark stays for next time', async () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client: c } = client(async () => {
      throw new Error('NotAllowedError');
    });
    expect(await restoreLocalReading(c)).toBe('unavailable');
    expect(flag()).not.toBeNull();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('with the mark, if initDeviceModel does not finish within RESTORE_TIMEOUT_MS: unavailable, and the mark stays', async () => {
    vi.useFakeTimers();
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client: c } = client(() => new Promise<void>(() => {}));
    let result: string | null = null;
    void restoreLocalReading(c).then((r) => {
      result = r;
    });
    await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS - 1);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe('unavailable');
    expect(flag()).not.toBeNull();
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });

  it('the deadline is short: about 10 s', () => {
    expect(RESTORE_TIMEOUT_MS).toBe(10_000);
  });
});

describe('enableLocalReading', () => {
  it('a successful initDeviceModel leaves the mark and passes on the download progress', async () => {
    const { client: c } = client(async (onProgress) => {
      onProgress?.(0.5);
      onProgress?.(1);
    });
    const progress: number[] = [];
    expect(await enableLocalReading(c, (f) => progress.push(f))).toBe('ready');
    expect(flag()).not.toBeNull();
    expect(progress).toEqual([0.5, 1]);
  });

  it('if initDeviceModel fails, it leaves no mark', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client: c } = client(async () => {
      throw new Error('API_NOT_ENABLED');
    });
    expect(await enableLocalReading(c, () => {})).toBe('unavailable');
    expect(flag()).toBeNull();
    consoleError.mockRestore();
  });
});

describe('localFailureCounter', () => {
  it('three local failures in a row clear the mark and warn once; a success resets the count', () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const onLimit = vi.fn();
    const counter = localFailureCounter(onLimit);
    counter.failure();
    counter.failure();
    counter.success();
    counter.failure();
    counter.failure();
    expect(onLimit).not.toHaveBeenCalled();
    expect(flag()).not.toBeNull();
    counter.failure();
    expect(onLimit).toHaveBeenCalledTimes(1);
    expect(flag()).toBeNull();
    // The count goes back to zero: another three are needed.
    counter.failure();
    counter.failure();
    expect(onLimit).toHaveBeenCalledTimes(1);
  });
});
