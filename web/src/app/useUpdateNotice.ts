import { useRegisterSW } from 'virtual:pwa-register/react';

/**
 * La versión nueva de la app. El service worker (vite-plugin-pwa, `registerType: 'prompt'`) se registra aquí, una vez
 * por carga de la página. Una pestaña abierta conserva su propia versión, servida desde la precarga vieja, hasta que
 * el usuario pulsa Recargar o se cierran todas las pestañas: nada se recarga solo, así que una captura en curso no se
 * pierde y un chunk perezoso de la versión vieja no desaparece bajo la página abierta.
 *
 * `ready` es verdadero cuando hay una versión nueva esperando. `reload` la activa y recarga la página; `dismiss`
 * oculta el aviso y la versión nueva sigue esperando. En desarrollo el complemento no registra nada (sin service
 * worker, sin aviso); un fallo del registro va solo a la consola.
 */
export function useUpdateNotice(): { ready: boolean; reload: () => void; dismiss: () => void } {
  const {
    needRefresh: [ready, setReady],
    updateServiceWorker,
  } = useRegisterSW({
    // Como antes con registerSW.js: se registra al terminar de cargar la página, sin competir con ella.
    immediate: false,
    onRegisterError: (error: unknown) => console.error('No se pudo registrar el service worker', error),
  });
  return {
    ready,
    reload: () => {
      updateServiceWorker(true).catch((error: unknown) => console.error('No se pudo activar la versión nueva', error));
    },
    dismiss: () => setReady(false),
  };
}
