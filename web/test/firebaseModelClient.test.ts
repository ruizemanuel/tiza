import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_TIMEOUT_MS, ON_DEVICE_TIMEOUT_MS } from '@tiza/shared';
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

const answer = { response: { text: () => '{"text":"48"}', inferenceSource: 'on_device' } };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** generateContent compartido por todos los modelos; cada llamada queda pendiente hasta resolverla a mano. */
function manualDevice() {
  const pending: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const generateContent = vi.fn(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  sdk.getGenerativeModel.mockImplementation(() => ({ chromeAdapter: {}, generateContent, initializeDeviceModel: vi.fn() }));
  return { pending, generateContent };
}

it('las llamadas locales van de a una, también con claves distintas', async () => {
  const device = manualDevice();
  const client = createFirebaseModelClient();
  const first = client.generate(call());
  const second = client.generate(call({ inputLanguages: ['en'] }));
  await flush();
  expect(device.generateContent).toHaveBeenCalledTimes(1);
  device.pending[0].resolve(answer);
  await expect(first).resolves.toMatchObject({ source: 'ON_DEVICE' });
  await flush();
  expect(device.generateContent).toHaveBeenCalledTimes(2);
  device.pending[1].resolve(answer);
  await expect(second).resolves.toMatchObject({ source: 'ON_DEVICE' });
});

it('si la primera llamada local falla, la segunda igual se ejecuta', async () => {
  const device = manualDevice();
  const client = createFirebaseModelClient();
  const first = client.generate(call());
  const second = client.generate(call());
  await flush();
  expect(device.generateContent).toHaveBeenCalledTimes(1);
  device.pending[0].reject(new Error('sesión destruida'));
  await expect(first).rejects.toThrow('sesión destruida');
  await flush();
  expect(device.generateContent).toHaveBeenCalledTimes(2);
  device.pending[1].resolve(answer);
  await expect(second).resolves.toMatchObject({ source: 'ON_DEVICE' });
});

it('una llamada de nube no espera a la cola local', async () => {
  const device = manualDevice();
  const client = createFirebaseModelClient();
  void client.generate(call());
  await flush();
  void client.generate(call({ route: 'cloud' }));
  await flush();
  expect(device.generateContent).toHaveBeenCalledTimes(2);
});

it('una llamada local que nunca termina rechaza a los 120 s, y la siguiente corre', async () => {
  vi.useFakeTimers();
  try {
    const device = manualDevice();
    const client = createFirebaseModelClient();
    let outcome = 'pending';
    client.generate(call()).then(
      () => (outcome = 'resolved'),
      (e: Error) => (outcome = e.message),
    );
    const second = client.generate(call());
    await vi.advanceTimersByTimeAsync(0);
    expect(device.generateContent).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ON_DEVICE_TIMEOUT_MS - 1);
    expect(outcome).toBe('pending');
    expect(device.generateContent).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(ON_DEVICE_TIMEOUT_MS).toBe(120_000);
    expect(outcome).toBe('on-device call timed out after 120 s');
    expect(device.generateContent).toHaveBeenCalledTimes(2);
    device.pending[1].resolve(answer);
    await expect(second).resolves.toMatchObject({ source: 'ON_DEVICE' });
    // La llamada que terminó a tiempo no deja el plazo andando.
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('una llamada de nube sin modelo rechaza sin crear el modelo', async () => {
  await expect(createFirebaseModelClient().generate(call({ route: 'cloud', cloudModel: undefined }))).rejects.toThrow(/sin modelo/);
  expect(sdk.getGenerativeModel).not.toHaveBeenCalled();
});

it('los modelos de nube llevan el tope de tiempo de 60 s', async () => {
  sdk.getGenerativeModel.mockReturnValue(fakeModel({ adapter: true, source: 'in_cloud' }));
  await createFirebaseModelClient().generate(call({ route: 'cloud' }));
  expect(CLOUD_TIMEOUT_MS).toBe(60000);
  expect(sdk.getGenerativeModel).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ mode: 'only_in_cloud' }),
    { timeout: CLOUD_TIMEOUT_MS },
  );
});

describe('prefer_on_device', () => {
  const prefer = (over: Partial<ModelCall> = {}) => call({ route: 'prefer_on_device', cloudModel: 'gemini-3.5-flash-lite', ...over });

  it('crea un modelo PREFER_ON_DEVICE con la nube y el dispositivo configurados, y el tope de 60 s', async () => {
    sdk.getGenerativeModel.mockReturnValue(fakeModel({ adapter: true, source: 'in_cloud' }));
    const r = await createFirebaseModelClient().generate(prefer());
    expect(r).toEqual({ text: '{"text":"48"}', source: 'IN_CLOUD' });
    expect(sdk.getGenerativeModel).toHaveBeenCalledWith(
      expect.anything(),
      {
        mode: 'prefer_on_device',
        inCloudParams: {
          model: 'gemini-3.5-flash-lite',
          systemInstruction: 'sys',
          generationConfig: { responseMimeType: 'application/json', responseJsonSchema: { type: 'object' } },
        },
        onDeviceParams: {
          createOptions: {
            expectedInputs: [{ type: 'text', languages: ['en', 'es'] }],
            expectedOutputs: [{ type: 'text', languages: ['en', 'es'] }],
            initialPrompts: [{ role: 'system', content: [{ type: 'text', value: 'sys' }] }],
          },
          promptOptions: { responseConstraint: { type: 'object' } },
        },
      },
      { timeout: CLOUD_TIMEOUT_MS },
    );
  });

  it('devuelve la fuente real: on_device es ON_DEVICE', async () => {
    sdk.getGenerativeModel.mockReturnValue(fakeModel({ adapter: true, source: 'on_device' }));
    await expect(createFirebaseModelClient().generate(prefer())).resolves.toMatchObject({ source: 'ON_DEVICE' });
  });

  it('sin adaptador del dispositivo igual llama: el SDK va a la nube con el modelo pedido', async () => {
    const model = fakeModel({ adapter: false, source: 'in_cloud' });
    sdk.getGenerativeModel.mockReturnValue(model);
    await expect(createFirebaseModelClient().generate(prefer())).resolves.toMatchObject({ source: 'IN_CLOUD' });
    expect(model.generateContent).toHaveBeenCalledTimes(1);
  });

  it('sin modelo de nube rechaza sin crear el modelo', async () => {
    await expect(createFirebaseModelClient().generate(prefer({ cloudModel: undefined }))).rejects.toThrow(/sin modelo/);
    expect(sdk.getGenerativeModel).not.toHaveBeenCalled();
  });

  it('espera su turno en la cola del dispositivo: puede correr en él', async () => {
    const device = manualDevice();
    const client = createFirebaseModelClient();
    const first = client.generate(call());
    const second = client.generate(prefer());
    await flush();
    expect(device.generateContent).toHaveBeenCalledTimes(1);
    device.pending[0].resolve(answer);
    await expect(first).resolves.toMatchObject({ source: 'ON_DEVICE' });
    await flush();
    expect(device.generateContent).toHaveBeenCalledTimes(2);
    device.pending[1].resolve(answer);
    await expect(second).resolves.toMatchObject({ source: 'ON_DEVICE' });
  });

  it('dos llamadas iguales reutilizan un modelo; otro modelo de nube crea otro', async () => {
    sdk.getGenerativeModel.mockImplementation(() => fakeModel({ adapter: true, source: 'on_device' }));
    const client = createFirebaseModelClient();
    await client.generate(prefer());
    await client.generate(prefer());
    expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(1);
    await client.generate(prefer({ cloudModel: 'gemini-3.1-flash-lite' }));
    expect(sdk.getGenerativeModel).toHaveBeenCalledTimes(2);
  });
});
