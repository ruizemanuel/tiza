import type { ModelClient } from './modelClient';

/*
 * The app's only AI Logic client. Each client has its own queue of local calls (one local call at a time, for all
 * keys: firebaseModelClient.ts), so ticket generation and reading have to use the same one. Firebase AI is loaded on
 * first use, not when the page loads.
 */

let loaded: Promise<ModelClient> | null = null;

/** The client, created only once. If the module could not be loaded, the next request tries again. */
export function appModelClient(): Promise<ModelClient> {
  loaded ??= import('./firebaseModelClient').then(
    (m) => m.createFirebaseModelClient(),
    (error: unknown) => {
      loaded = null;
      throw error;
    },
  );
  return loaded;
}

/** The same client, as a ModelClient that can be passed before it is loaded: each call waits for appModelClient. */
export const lazyAppClient: ModelClient = {
  initDeviceModel: async (onProgress) => (await appModelClient()).initDeviceModel(onProgress),
  generate: async (call) => (await appModelClient()).generate(call),
};

/**
 * Loads the client before it is needed. The reading page calls it when it opens: that way "Turn on reading" reaches
 * `initDeviceModel` inside the gesture, without waiting for the module download.
 */
export function preloadAppModelClient(): void {
  appModelClient().catch((error: unknown) => console.error('Could not load Firebase AI', error));
}
