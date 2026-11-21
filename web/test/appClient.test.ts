import { describe, expect, it, vi } from 'vitest';
import type { ModelCall } from '../src/ai/modelClient';

/*
 * El cliente de AI Logic de la app: uno solo, aunque lo pidan la generación de tickets (appModelClient) y la lectura
 * (lazyAppClient). Cada cliente tiene su propia cola de llamadas locales, así que dos romperían "una llamada local a
 * la vez".
 */
const h = vi.hoisted(() => ({
  created: [] as { initDeviceModel: ReturnType<typeof vi.fn>; generate: ReturnType<typeof vi.fn> }[],
}));
vi.mock('../src/ai/firebaseModelClient', () => ({
  createFirebaseModelClient: () => {
    const client = { initDeviceModel: vi.fn(async () => {}), generate: vi.fn(async () => ({ text: '{}', source: 'IN_CLOUD' })) };
    h.created.push(client);
    return client;
  },
}));

const { appModelClient, lazyAppClient } = await import('../src/ai/appClient');

describe('appClient', () => {
  it('la generación y la lectura usan el mismo cliente, creado una sola vez', async () => {
    const first = await appModelClient();
    const progress = () => {};
    await lazyAppClient.initDeviceModel(progress);
    const call = { route: 'cloud', cloudModel: 'm', system: 's', userText: 'u', schema: {}, inputLanguages: ['es'] } as unknown as ModelCall;
    await lazyAppClient.generate(call);
    expect(await appModelClient()).toBe(first);
    expect(h.created).toHaveLength(1);
    expect(h.created[0].initDeviceModel).toHaveBeenCalledWith(progress);
    expect(h.created[0].generate).toHaveBeenCalledWith(call);
  });
});
