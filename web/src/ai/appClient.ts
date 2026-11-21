import type { ModelClient } from './modelClient';

/*
 * El único cliente de AI Logic de la app. Cada cliente tiene su propia cola de llamadas locales (una llamada local a la
 * vez, para todas las claves: firebaseModelClient.ts), así que la generación de tickets y la lectura tienen que usar el
 * mismo. Firebase AI entra recién en el primer uso, no en la carga de la página.
 */

let loaded: Promise<ModelClient> | null = null;

/** El cliente, creado una sola vez. Si el módulo no se pudo cargar, el próximo pedido lo vuelve a intentar. */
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

/** El mismo cliente, como un ModelClient que se puede pasar antes de cargarlo: cada llamada espera a appModelClient. */
export const lazyAppClient: ModelClient = {
  initDeviceModel: async (onProgress) => (await appModelClient()).initDeviceModel(onProgress),
  generate: async (call) => (await appModelClient()).generate(call),
};

/**
 * Carga el cliente antes de que haga falta. La página de lectura lo llama al abrirse: así "Activar la lectura" llega a
 * `initDeviceModel` dentro del gesto, sin esperar la descarga del módulo.
 */
export function preloadAppModelClient(): void {
  appModelClient().catch((error: unknown) => console.error('No se pudo cargar Firebase AI', error));
}
