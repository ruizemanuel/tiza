import { describe, expect, it, vi } from 'vitest';
import type { ModelCall } from '../src/ai/modelClient';

/*
 * The app's AI Logic client: a single one, even if both ticket generation (appModelClient) and reading
 * (lazyAppClient) ask for it. Each client has its own queue of local calls, so two would break "one local call at a
 * time".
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
  it('generation and reading use the same client, created only once', async () => {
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
