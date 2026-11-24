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
  // Read by the App Check SDK when it initializes. Only assigned in development.
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

/** Persistent Firestore cache: the images of the slips waiting to be read fit in. */
export const FIRESTORE_CACHE_BYTES = 200 * 1024 * 1024;

let app: FirebaseApp | undefined;
let ai: AI | undefined;
let db: Firestore | undefined;
let auth: Auth | undefined;
let remoteConfig: RemoteConfig | undefined;

/**
 * Initializes Firebase and App Check the first time it is called and memoizes the app. Importing this module does not
 * initialize anything. There is a single initializeApp and a single initializeAppCheck; all the services below use this
 * app, so App Check is already active when any of them makes its first call.
 */
export function getTizaApp(): FirebaseApp {
  if (app) return app;

  // Each variable is read by name: Vite replaces only the ones that appear written out.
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

  // Development only: a fixed debug token (VITE_APPCHECK_DEBUG_TOKEN) works in any browser;
  // without it, the SDK generates one and shows it in the console. A production build does not include this block.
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

/** AI Logic over Tiza's app. There is a single getAI() call per app. */
export function getTizaAI(): AI {
  ai ??= getAI(getTizaApp(), { backend: new GoogleAIBackend() });
  return ai;
}

/**
 * Firestore with a persistent cache in IndexedDB shared between tabs, of 200 MB. `ignoreUndefinedProperties`
 * leaves out optional fields without a value (a reading's `mark` and `ms`) instead of rejecting the write.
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

/** Remote Config unconfigured: the defaults and the interval are set by `subscribeConfig`. */
export function getTizaRemoteConfig(): RemoteConfig {
  remoteConfig ??= getRemoteConfig(getTizaApp());
  return remoteConfig;
}
