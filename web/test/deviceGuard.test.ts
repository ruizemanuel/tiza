import { expect, it } from 'vitest';
import { assertOnDeviceAdapter } from '../src/ai/deviceGuard';

it('lanza si el modelo no tiene el campo del adaptador', () => {
  expect(() => assertOnDeviceAdapter({})).toThrow(/adaptador/);
});
it('lanza si el adaptador del dispositivo está vacío', () => {
  expect(() => assertOnDeviceAdapter({ chromeAdapter: undefined })).toThrow(/adaptador/);
});
it('no lanza si hay adaptador del dispositivo', () => {
  expect(() => assertOnDeviceAdapter({ chromeAdapter: {} })).not.toThrow();
});
