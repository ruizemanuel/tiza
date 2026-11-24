import { expect, it } from 'vitest';
import { assertOnDeviceAdapter } from '../src/ai/deviceGuard';

it('throws if the model does not have the adapter field', () => {
  expect(() => assertOnDeviceAdapter({})).toThrow(/device adapter/);
});
it('throws if the device adapter is empty', () => {
  expect(() => assertOnDeviceAdapter({ chromeAdapter: undefined })).toThrow(/device adapter/);
});
it('does not throw if there is a device adapter', () => {
  expect(() => assertOnDeviceAdapter({ chromeAdapter: {} })).not.toThrow();
});
