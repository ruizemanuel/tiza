// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelClient } from '../src/ai/modelClient';
import { LOCAL_READING_FLAG, RESTORE_TIMEOUT_MS, enableLocalReading, localFailureCounter, restoreLocalReading } from '../src/app/reading/capability';

/** Un cliente cuyo initDeviceModel hace lo que diga la prueba. */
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
  it('sin la marca no llama a initDeviceModel: la lectura local queda apagada', async () => {
    const { client: c, initDeviceModel } = client();
    expect(await restoreLocalReading(c)).toBe('unavailable');
    expect(initDeviceModel).not.toHaveBeenCalled();
  });

  it('con la marca, llama a initDeviceModel y queda lista', async () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const { client: c, initDeviceModel } = client();
    expect(await restoreLocalReading(c)).toBe('ready');
    expect(initDeviceModel).toHaveBeenCalledTimes(1);
  });

  it('con la marca, si initDeviceModel falla: no disponible, y la marca queda para la próxima vez', async () => {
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

  it('con la marca, si initDeviceModel no termina en RESTORE_TIMEOUT_MS: no disponible, y la marca queda', async () => {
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

  it('el plazo es corto: unos 10 s', () => {
    expect(RESTORE_TIMEOUT_MS).toBe(10_000);
  });
});

describe('enableLocalReading', () => {
  it('un initDeviceModel exitoso deja la marca y pasa el progreso de la descarga', async () => {
    const { client: c } = client(async (onProgress) => {
      onProgress?.(0.5);
      onProgress?.(1);
    });
    const progress: number[] = [];
    expect(await enableLocalReading(c, (f) => progress.push(f))).toBe('ready');
    expect(flag()).not.toBeNull();
    expect(progress).toEqual([0.5, 1]);
  });

  it('si initDeviceModel falla, no deja la marca', async () => {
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
  it('tres fallas locales seguidas borran la marca y avisan una vez; un éxito reinicia la cuenta', () => {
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
    // La cuenta vuelve a cero: hacen falta otras tres.
    counter.failure();
    counter.failure();
    expect(onLimit).toHaveBeenCalledTimes(1);
  });
});
