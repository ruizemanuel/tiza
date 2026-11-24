/**
 * Without a device adapter, the SDK (firebase 13.3.0) sends an ONLY_ON_DEVICE call to the cloud.
 * This guard reads the GenerativeModel's internal `chromeAdapter` field and fails closed:
 * if it is missing or empty, the local call does not go out. That is why `firebase` is pinned to an exact version.
 */
export function assertOnDeviceAdapter(model: object): void {
  if (!(model as { chromeAdapter?: unknown }).chromeAdapter) {
    throw new Error(
      'the SDK has no device adapter in this browser (there is no local model), ' +
        'or the SDK internal field chromeAdapter changed; the local call is not sent',
    );
  }
}
