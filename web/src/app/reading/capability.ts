import type { ModelClient } from '../../ai/modelClient';

/*
 * Si este navegador lee las tiras en local, con Gemini Nano por Firebase AI Logic (D15).
 *
 * - "Activar la lectura en este equipo" llama a `initDeviceModel` tras el gesto del docente: si el modelo hay que
 *   descargarlo, Chrome lo pide así. Si sale bien, queda la marca LOCAL_READING_FLAG en localStorage.
 * - Al volver a abrir la app, con la marca, `restoreLocalReading` llama a `initDeviceModel` sin gesto. En
 *   `@firebase/ai` 3.1.0 (firebase 13.3.0) eso solo descarga, y entonces necesita el gesto, cuando el modelo no está
 *   disponible todavía; si ya está, no descarga nada. Si falla, la capacidad queda `unavailable` y la marca sigue: la
 *   próxima apertura vuelve a probar, y el botón vuelve a estar.
 * - Tres fallas locales seguidas (localFailureCounter) borran la marca.
 *
 * `unknown` es antes de mirar; `checking`, mientras `restoreLocalReading` espera a `initDeviceModel`.
 */

export type LocalCapability = 'unknown' | 'checking' | 'ready' | 'unavailable';

/** La marca en localStorage: este navegador activó la lectura local. */
export const LOCAL_READING_FLAG = 'tiza.localReading';

/** Cuántas fallas locales seguidas apagan la lectura local. */
export const LOCAL_FAILURE_LIMIT = 3;

function hasFlag(): boolean {
  try {
    return localStorage.getItem(LOCAL_READING_FLAG) !== null;
  } catch {
    return false; // sin localStorage, no hay marca
  }
}

function setFlag(): void {
  try {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
  } catch {
    // Sin localStorage, la lectura local dura lo que dure la página.
  }
}

/** Borra la marca: la próxima apertura no restaura la lectura local. */
export function forgetLocalReading(): void {
  try {
    localStorage.removeItem(LOCAL_READING_FLAG);
  } catch {
    // Sin localStorage no había marca.
  }
}

/** Activa la lectura local. Solo tras un gesto del docente: la descarga del modelo lo necesita. */
export async function enableLocalReading(client: ModelClient, onProgress: (fraction: number) => void): Promise<LocalCapability> {
  try {
    await client.initDeviceModel(onProgress);
  } catch (error) {
    console.error('No se pudo activar la lectura en este equipo', error);
    return 'unavailable';
  }
  setFlag();
  return 'ready';
}

/** Sin gesto: vuelve a preparar el modelo local solo si este navegador lo activó antes. */
export async function restoreLocalReading(client: ModelClient): Promise<LocalCapability> {
  if (!hasFlag()) return 'unavailable';
  try {
    await client.initDeviceModel();
    return 'ready';
  } catch (error) {
    console.error('No se pudo volver a preparar la lectura en este equipo', error);
    return 'unavailable';
  }
}

/**
 * Cuenta las fallas locales seguidas del motor. A la LOCAL_FAILURE_LIMIT borra la marca, avisa `onLimit` y vuelve a
 * cero; una lectura local que sale bien también la vuelve a cero.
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
