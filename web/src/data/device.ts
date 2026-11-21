import { upsertDevice } from './repo';
import type { DeviceDoc } from './schema';

const DEVICE_ID_KEY = 'tiza.deviceId';
/** Cada cuánto avisa el equipo que sigue activo, con la pestaña visible. */
export const HEARTBEAT_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let deviceId: string | undefined;

/**
 * El id de este navegador: se crea una vez con crypto.randomUUID() y queda en localStorage ('tiza.deviceId'). Si el
 * navegador no deja usar localStorage, dura lo que dure la página.
 */
export function getDeviceId(): string {
  if (deviceId) return deviceId;
  try {
    deviceId = localStorage.getItem(DEVICE_ID_KEY) ?? undefined;
  } catch {
    // Sin acceso a localStorage: se usa un id nuevo para esta página.
  }
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    try {
      localStorage.setItem(DEVICE_ID_KEY, deviceId);
    } catch {
      // Ídem: el id no sobrevive a la página.
    }
  }
  return deviceId;
}

/** Un puntero grueso (pantalla táctil como puntero principal) es un teléfono o una tableta. */
export function deviceKind(): 'web_desktop' | 'web_mobile' {
  return matchMedia('(pointer: coarse)').matches ? 'web_mobile' : 'web_desktop';
}

/**
 * Escribe `devices/{deviceId}` al empezar y cada HEARTBEAT_MS mientras la pestaña está visible. Al volver a verse,
 * escribe enseguida si ya pasó ese tiempo. `canReadLocal` se consulta en cada latido. Con `writeNow`, el primer latido
 * escribe aunque la pestaña esté oculta: así un cambio de `canReadLocal` llega a la ficha del equipo enseguida. Devuelve
 * la función para parar.
 */
export function startHeartbeat(uid: string, canReadLocal: () => boolean, { writeNow = false }: { writeNow?: boolean } = {}): () => void {
  let last = Number.NEGATIVE_INFINITY;
  const beat = (always = false) => {
    if (!always && document.visibilityState !== 'visible') return;
    last = Date.now();
    const device: DeviceDoc = { kind: deviceKind(), canReadLocal: canReadLocal(), lastActiveAt: last };
    upsertDevice(uid, getDeviceId(), device).catch((error: unknown) => console.error('No se pudo registrar este equipo', error));
  };
  const onVisibility = () => {
    if (Date.now() - last >= HEARTBEAT_MS) beat();
  };

  beat(writeNow);
  const timer = setInterval(() => beat(), HEARTBEAT_MS);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** Si algún equipo que lee en local estuvo activo en las últimas 24 h, el borde incluido (spec §6.4, "Automático"). */
export function localReaderActiveWithin24h(devices: readonly DeviceDoc[], now: number): boolean {
  return devices.some((d) => d.canReadLocal && d.lastActiveAt >= now - DAY_MS);
}
