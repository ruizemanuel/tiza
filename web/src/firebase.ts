import { initializeApp } from 'firebase/app';
import type { FirebaseApp } from 'firebase/app';
import { ReCaptchaEnterpriseProvider, initializeAppCheck } from 'firebase/app-check';
import { GoogleAIBackend, getAI } from 'firebase/ai';
import type { AI } from 'firebase/ai';
import { getAuth } from 'firebase/auth';
import type { Auth } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import { getRemoteConfig } from 'firebase/remote-config';
import type { RemoteConfig } from 'firebase/remote-config';

declare global {
  // Lo lee el SDK de App Check al inicializarse. Solo se asigna en desarrollo.
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

/** Caché persistente de Firestore: entran las imágenes de las tiras que esperan su lectura. */
export const FIRESTORE_CACHE_BYTES = 200 * 1024 * 1024;

let app: FirebaseApp | undefined;
let ai: AI | undefined;
let db: Firestore | undefined;
let auth: Auth | undefined;
let remoteConfig: RemoteConfig | undefined;

/**
 * Inicializa Firebase y App Check la primera vez que se llama y memoriza la app. Importar este módulo no inicializa
 * nada. Hay un solo initializeApp y un solo initializeAppCheck; todos los servicios de abajo usan esta app, así que
 * App Check ya está activo cuando cualquiera hace su primera llamada.
 */
export function getTizaApp(): FirebaseApp {
  if (app) return app;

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

  const created = initializeApp({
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
  initializeAppCheck(created, {
    provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_SITE_KEY!),
    isTokenAutoRefreshEnabled: true,
  });

  app = created;
  return app;
}

/** AI Logic sobre la app de Tiza. Hay una sola llamada a getAI() por app. */
export function getTizaAI(): AI {
  ai ??= getAI(getTizaApp(), { backend: new GoogleAIBackend() });
  return ai;
}

/**
 * Firestore con caché persistente en IndexedDB compartida entre pestañas, de 200 MB. `ignoreUndefinedProperties`
 * deja afuera los campos opcionales sin valor (`mark` y `ms` de una lectura) en lugar de rechazar la escritura.
 */
export function getTizaDb(): Firestore {
  db ??= initializeFirestore(getTizaApp(), {
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: FIRESTORE_CACHE_BYTES }),
  });
  return db;
}

export function getTizaAuth(): Auth {
  auth ??= getAuth(getTizaApp());
  return auth;
}

/** Remote Config sin configurar: los valores por defecto y el intervalo los fija `subscribeConfig`. */
export function getTizaRemoteConfig(): RemoteConfig {
  remoteConfig ??= getRemoteConfig(getTizaApp());
  return remoteConfig;
}
