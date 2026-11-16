import { beforeEach, expect, it, vi } from 'vitest';
import { createFirebaseModelClient } from '../src/ai/firebaseModelClient';
import type { ModelCall } from '../src/ai/modelClient';

const sdk = vi.hoisted(() => ({ getGenerativeModel: vi.fn() }));
vi.mock('firebase/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/ai')>()),
  getGenerativeModel: sdk.getGenerativeModel,
}));
vi.mock('../src/firebase', () => ({ getTizaAI: () => ({}) }));

function fakeModel(opts: { adapter: boolean; source?: string }) {
  return {
    chromeAdapter: opts.adapter ? {} : undefined,
    generateContent: vi.fn(async () => ({ response: { text: () => '{"text":"48"}', inferenceSource: opts.source } })),
    initializeDeviceModel: vi.fn(async () => {}),
  };
}

const call = (over: Partial<ModelCall> = {}): ModelCall => ({
  route: 'on_device',
  cloudModel: 'gemini-3.8-flash',
  system: 'sys',
  userText: 'hint',
  schema: { type: 'object' },
  inputLanguages: ['en', 'es'],
  ...over,
});

beforeEach(() => {
  sdk.getGenerativeModel.mockReset();
});

it('una llamada local sin adaptador del dispositivo rechaza sin llamar a generateContent', async () => {
  const model = fakeModel({ adapter: false });
  sdk.getGenerativeModel.mockReturnValue(model);
  await expect(createFirebaseModelClient().generate(call())).rejects.toThrow(/adaptador/);
  expect(model.generateContent).not.toHaveBeenCalled();
});

it('initDeviceModel sin adaptador del dispositivo rechaza sin llamar a initializeDeviceModel', async () => {
  const model = fakeModel({ adapter: false });
  sdk.getGenerativeModel.mockReturnValue(model);
  await expect(createFirebaseModelClient().initDeviceModel()).rejects.toThrow(/adaptador/);
  expect(model.initializeDeviceModel).not.toHaveBeenCalled();
});

it('una imagen image/webp rechaza antes de crear el modelo', async () => {
  const image = new Blob(['x'], { type: 'image/webp' });
  await expect(createFirebaseModelClient().generate(call({ route: 'cloud', image }))).rejects.toThrow(/image\/webp/);
  expect(sdk.getGenerativeModel).not.toHaveBeenCalled();
});

it.each([
  ['on_device', 'ON_DEVICE'],
  ['in_cloud', 'IN_CLOUD'],
  ['elsewhere', 'elsewhere'],
])('traduce la fuente %s del SDK a %s', async (sdkSource, source) => {
  sdk.getGenerativeModel.mockReturnValue(fakeModel({ adapter: true, source: sdkSource }));
  const r = await createFirebaseModelClient().generate(call({ route: 'cloud' }));
  expect(r).toEqual({ text: '{"text":"48"}', source });
});

it('dos llamadas locales iguales reutilizan un solo modelo', async () => {
  sdk.getGenerativeModel.mockImplementation(() => fakeModel({ adapter: true, source: 'on_device' }));
  const client = createFirebaseModelClient();
  await client.generate(call());
  await client.generate(call());
  expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(1);
});

it('cambiar idiomas, imagen o esquema crea otro modelo local', async () => {
  sdk.getGenerativeModel.mockImplementation(() => fakeModel({ adapter: true, source: 'on_device' }));
  const client = createFirebaseModelClient();
  await client.generate(call());
  await client.generate(call({ inputLanguages: ['en'] }));
  await client.generate(call({ image: new Blob(['x'], { type: 'image/png' }) }));
  await client.generate(call({ schema: { type: 'object', required: ['answers'] } }));
  expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(4);
});
