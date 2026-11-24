import { upsertDevice } from './repo';
import type { DeviceDoc } from './schema';

const DEVICE_ID_KEY = 'tiza.deviceId';
/** How often the device reports that it is still active, with the tab visible. */
export const HEARTBEAT_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let deviceId: string | undefined;

/**
 * The id of this browser: created once with crypto.randomUUID() and kept in localStorage ('tiza.deviceId'). If the
 * browser does not allow localStorage, it lasts as long as the page.
 */
export function getDeviceId(): string {
  if (deviceId) return deviceId;
  try {
    deviceId = localStorage.getItem(DEVICE_ID_KEY) ?? undefined;
  } catch {
    // Without access to localStorage: a new id is used for this page.
  }
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    try {
      localStorage.setItem(DEVICE_ID_KEY, deviceId);
    } catch {
      // Same: the id does not survive the page.
    }
  }
  return deviceId;
}

/** A coarse pointer (touch screen as the primary pointer) is a phone or a tablet. */
export function deviceKind(): 'web_desktop' | 'web_mobile' {
  return matchMedia('(pointer: coarse)').matches ? 'web_mobile' : 'web_desktop';
}

/**
 * Writes `devices/{deviceId}` at the start and every HEARTBEAT_MS while the tab is visible. When it becomes visible
 * again, it writes at once if that time has passed. `canReadLocal` is queried at each heartbeat. With `writeNow`, the
 * first heartbeat writes even if the tab is hidden: that way a change in `canReadLocal` reaches the device's record
 * at once. Returns the function to stop.
 */
export function startHeartbeat(uid: string, canReadLocal: () => boolean, { writeNow = false }: { writeNow?: boolean } = {}): () => void {
  let last = Number.NEGATIVE_INFINITY;
  const beat = (always = false) => {
    if (!always && document.visibilityState !== 'visible') return;
    last = Date.now();
    const device: DeviceDoc = { kind: deviceKind(), canReadLocal: canReadLocal(), lastActiveAt: last };
    upsertDevice(uid, getDeviceId(), device).catch((error: unknown) => console.error('Could not register this device', error));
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

/** Whether any device that reads locally was active in the last 24 h, the edge included (spec §6.4, "Automatic"). */
export function localReaderActiveWithin24h(devices: readonly DeviceDoc[], now: number): boolean {
  return devices.some((d) => d.canReadLocal && d.lastActiveAt >= now - DAY_MS);
}
