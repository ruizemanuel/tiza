import { initializeApp } from 'firebase/app';
import { ReCaptchaEnterpriseProvider, initializeAppCheck } from 'firebase/app-check';
import { GoogleAIBackend, getAI } from 'firebase/ai';
import type { AI } from 'firebase/ai';

declare global {
  // Lo lee el SDK de App Check al inicializarse. Solo se asigna en desarrollo.
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

let ai: AI | undefined;

/**
 * Inicializa Firebase, App Check y AI Logic la primera vez que se llama y memoriza el resultado.
 * Importar este módulo no inicializa nada. Hay una sola llamada a getAI() por app.
 */
export function getTizaAI(): AI {
  if (ai) return ai;

  // Cada variable se lee por nombre: Vite reemplaza solo las que aparecen escritas.
  const env = {
    VITE_FIREBASE_API_KEY: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
    VITE_FIREBASE_AUTH_DOMAIN: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
    VITE_FIREBASE_PROJECT_ID: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
    VITE_FIREBASE_STORAGE_BUCKET: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
    VITE_FIREBASE_MESSAGING_SENDER_ID: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
    VITE_FIREBASE_APP_ID: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
    VITE_RECAPTCHA_SITE_KEY: import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined,
  };
  const missing = Object.entries(env)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Falta configuración de Firebase: ${missing.join(', ')}. Completala en web/.env.local (ver web/.env.example).`);
  }

  const app = initializeApp({
    apiKey: env.VITE_FIREBASE_API_KEY,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: env.VITE_FIREBASE_APP_ID,
  });

  // Solo en desarrollo: un debug token fijo (VITE_APPCHECK_DEBUG_TOKEN) sirve en cualquier navegador;
  // sin él, el SDK genera uno y lo muestra en la consola. Un build de producción no incluye este bloque.
  if (import.meta.env.DEV) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = (import.meta.env.VITE_APPCHECK_DEBUG_TOKEN as string | undefined) || true;
  }
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_SITE_KEY!),
    isTokenAutoRefreshEnabled: true,
  });

  ai = getAI(app, { backend: new GoogleAIBackend() });
  return ai;
}
