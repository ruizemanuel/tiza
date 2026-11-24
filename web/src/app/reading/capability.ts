import type { ModelClient } from '../../ai/modelClient';

/*
 * Whether this browser reads the slips locally, with Gemini Nano through Firebase AI Logic (D15).
 *
 * - "Turn on reading on this device" calls `initDeviceModel` after the teacher's gesture: if the model has to be
 *   downloaded, Chrome asks for it that way. If it goes well, the LOCAL_READING_FLAG mark stays in localStorage.
 * - When the app is reopened, with the mark, `restoreLocalReading` calls `initDeviceModel` without a gesture. In
 *   `@firebase/ai` 3.1.0 (firebase 13.3.0) that only downloads, and it then needs the gesture, when the model is not
 *   available yet; if it is already there, it downloads nothing. If it fails, or does not finish in
 *   RESTORE_TIMEOUT_MS, the capability stays `unavailable` and the mark stays: the next opening tries again, and the
 *   button is back. The deadline exists because the heartbeat and the engine wait for this answer: without it, a hung
 *   `initDeviceModel` (for example, a `create()` waiting for a `downloading` model) would leave the device neither
 *   announcing nor reading, not even in the cloud.
 * - Three local failures in a row (localFailureCounter) erase the mark.
 *
 * `unknown` is before looking; `checking`, while `restoreLocalReading` waits for `initDeviceModel`.
 */

export type LocalCapability = 'unknown' | 'checking' | 'ready' | 'unavailable';

/** The mark in localStorage: this browser turned on local reading. */
export const LOCAL_READING_FLAG = 'tiza.localReading';

/** How many consecutive local failures turn local reading off. */
export const LOCAL_FAILURE_LIMIT = 3;

/** How long `restoreLocalReading` waits for `initDeviceModel` before taking local reading as unavailable. */
export const RESTORE_TIMEOUT_MS = 10_000;

function hasFlag(): boolean {
  try {
    return localStorage.getItem(LOCAL_READING_FLAG) !== null;
  } catch {
    return false; // without localStorage, there is no mark
  }
}

function setFlag(): void {
  try {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
  } catch {
    // Without localStorage, local reading lasts as long as the page lasts.
  }
}

/** Erases the mark: the next opening does not restore local reading. */
export function forgetLocalReading(): void {
  try {
    localStorage.removeItem(LOCAL_READING_FLAG);
  } catch {
    // Without localStorage there was no mark.
  }
}

/** Turns on local reading. Only after a teacher's gesture: the model download needs it. */
export async function enableLocalReading(client: ModelClient, onProgress: (fraction: number) => void): Promise<LocalCapability> {
  try {
    await client.initDeviceModel(onProgress);
  } catch (error) {
    console.error('could not turn on reading on this device', error);
    return 'unavailable';
  }
  setFlag();
  return 'ready';
}

/**
 * Without a gesture: prepares the local model again only if this browser turned it on before, with a deadline of
 * RESTORE_TIMEOUT_MS. What `initDeviceModel` does after the deadline no longer changes the answer.
 */
export async function restoreLocalReading(client: ModelClient): Promise<LocalCapability> {
  if (!hasFlag()) return 'unavailable';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<LocalCapability>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`reading on this device was not ready in ${RESTORE_TIMEOUT_MS / 1000} s: it stays off, and the next opening tries again`);
      resolve('unavailable');
    }, RESTORE_TIMEOUT_MS);
  });
  const init = client.initDeviceModel().then(
    (): LocalCapability => 'ready',
    (error: unknown): LocalCapability => {
      console.error('could not prepare reading on this device again', error);
      return 'unavailable';
    },
  );
  try {
    return await Promise.race([init, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Counts the engine's consecutive local failures. At LOCAL_FAILURE_LIMIT it erases the mark, notifies `onLimit` and
 * goes back to zero; a local reading that goes well also resets it to zero.
 */
export function localFailureCounter(onLimit: () => void): { failure(): void; success(): void } {
  let count = 0;
  return {
    failure() {
      count++;
      if (count < LOCAL_FAILURE_LIMIT) return;
      count = 0;
      forgetLocalReading();
      onLimit();
    },
    success() {
      count = 0;
    },
  };
}
