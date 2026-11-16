/**
 * Sin adaptador del dispositivo, el SDK (firebase 13.3.0) manda a la nube una llamada ONLY_ON_DEVICE.
 * Esta protección lee el campo interno `chromeAdapter` del GenerativeModel y falla cerrada:
 * si falta o está vacío, la llamada local no sale. Por eso `firebase` está fijado a una versión exacta.
 */
export function assertOnDeviceAdapter(model: object): void {
  if (!(model as { chromeAdapter?: unknown }).chromeAdapter) {
    throw new Error(
      'el SDK no tiene adaptador del dispositivo en este navegador (no hay modelo local), ' +
        'o cambió el campo interno chromeAdapter del SDK; la llamada local no se envía',
    );
  }
}
