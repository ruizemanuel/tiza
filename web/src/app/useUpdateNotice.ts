import { useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

/**
 * The app's new version. The service worker (vite-plugin-pwa, `registerType: 'prompt'`) is registered here, once per
 * page load. An open tab keeps its own version, served from the old precache, until the user presses Reload or all the
 * tabs are closed: nothing reloads by itself, so a capture in progress is not lost.
 *
 * With several tabs: the new version takes control of all of them at once, and the plugin would call
 * `location.reload()` in each one. Here only the tab where Reload was pressed reloads (`requested`). The others show
 * the notice again, even if they had closed it (`switched`), and go on with their old version; if one opens a page
 * whose code changed, PageBoundary shows its notice instead of the page.
 *
 * `ready` is true when there is a new version waiting (or already activated by another tab). `reload` activates it and
 * reloads the page; `dismiss` hides the notice until another tab activates the new version, and while it is not
 * activated, the new version keeps waiting. In development the plugin registers nothing (no service worker, no notice);
 * a registration failure goes only to the console.
 */
export function useUpdateNotice(): { ready: boolean; reload: () => void; dismiss: () => void } {
  const requested = useRef(false);
  // Declared before the hook: the plugin stores `onNeedReload` on the first render, and its closure uses this setter.
  const [switched, setSwitched] = useState(false);
  const {
    needRefresh: [waiting, setWaiting],
    updateServiceWorker,
  } = useRegisterSW({
    // As before with registerSW.js: it registers when the page finishes loading, without competing with it.
    immediate: false,
    // The new version took control: this tab reloads only if the user asked for it here.
    onNeedReload: () => {
      if (requested.current) window.location.reload();
      else setSwitched(true);
    },
    onRegisterError: (error: unknown) => console.error('could not register the service worker', error),
  });
  return {
    ready: waiting || switched,
    reload: () => {
      // Another tab already activated the new version: there is nothing left waiting to activate, only to reload.
      if (switched) {
        window.location.reload();
        return;
      }
      requested.current = true;
      const failed = (error: unknown) => {
        requested.current = false;
        console.error('could not activate the new version', error);
      };
      try {
        // Outside the browser (the plugin in development) it returns undefined, not a promise.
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
