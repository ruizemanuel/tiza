/**
 * Without a device adapter, the SDK (firebase 13.3.0) sends an ONLY_ON_DEVICE call to the cloud.
 * This guard reads the GenerativeModel's internal `chromeAdapter` field and fails closed:
 * if it is missing or empty, the local call does not go out. That is why `firebase` is pinned to an exact version.
 */
export function assertOnDeviceAdapter(model: object): void {
  if (!(model as { chromeAdapter?: unknown }).chromeAdapter) {
    throw new Error(
      'el SDK no tiene adaptador del dispositivo en este navegador (no hay modelo local), ' +
        'o cambió el campo interno chromeAdapter del SDK; la llamada local no se envía',
    );
  }
}
