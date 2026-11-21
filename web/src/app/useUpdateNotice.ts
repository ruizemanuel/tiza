import { useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

/**
 * La versión nueva de la app. El service worker (vite-plugin-pwa, `registerType: 'prompt'`) se registra aquí, una vez
 * por carga de la página. Una pestaña abierta conserva su propia versión, servida desde la precarga vieja, hasta que
 * el usuario pulsa Recargar o se cierran todas las pestañas: nada se recarga solo, así que una captura en curso no se
 * pierde.
 *
 * Con varias pestañas: la versión nueva toma el control de todas a la vez, y el complemento llamaría a
 * `location.reload()` en cada una. Acá solo recarga la pestaña donde se pulsó Recargar (`requested`). Las demás
 * muestran el aviso otra vez, aunque lo hayan cerrado (`switched`), y siguen con su versión vieja; si una abre una
 * página cuyo código cambió, PageBoundary muestra su aviso en lugar de la página.
 *
 * `ready` es verdadero cuando hay una versión nueva esperando (o ya activada por otra pestaña). `reload` la activa y
 * recarga la página; `dismiss` oculta el aviso hasta que otra pestaña active la versión nueva, y mientras no se activa,
 * la versión nueva sigue esperando. En desarrollo el complemento no registra nada (sin service worker, sin aviso); un
 * fallo del registro va solo a la consola.
 */
export function useUpdateNotice(): { ready: boolean; reload: () => void; dismiss: () => void } {
  const requested = useRef(false);
  // Declarado antes del hook: el complemento guarda `onNeedReload` en el primer dibujo, y su cierre usa este setter.
  const [switched, setSwitched] = useState(false);
  const {
    needRefresh: [waiting, setWaiting],
    updateServiceWorker,
  } = useRegisterSW({
    // Como antes con registerSW.js: se registra al terminar de cargar la página, sin competir con ella.
    immediate: false,
    // La versión nueva tomó el control: esta pestaña solo se recarga si el usuario lo pidió acá.
    onNeedReload: () => {
      if (requested.current) window.location.reload();
      else setSwitched(true);
    },
    onRegisterError: (error: unknown) => console.error('No se pudo registrar el service worker', error),
  });
  return {
    ready: waiting || switched,
    reload: () => {
      // Otra pestaña ya activó la versión nueva: no queda nada esperando que activar, solo recargar.
      if (switched) {
        window.location.reload();
        return;
      }
      requested.current = true;
      const failed = (error: unknown) => {
        requested.current = false;
        console.error('No se pudo activar la versión nueva', error);
      };
      try {
        // Fuera del navegador (el complemento en desarrollo) devuelve undefined, no una promesa.
        Promise.resolve(updateServiceWorker(true)).catch(failed);
      } catch (error) {
        failed(error);
      }
    },
    dismiss: () => {
      setWaiting(false);
      setSwitched(false);
    },
  };
}
