import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { subscribeUser } from '../data/auth';
import type { TizaUser } from '../data/auth';
import { isOnline, subscribeConnectivity } from '../data/connectivity';
import { getDeviceId } from '../data/device';
import { CONFIG_DEFAULTS, subscribeConfig } from '../data/remoteConfig';
import type { TizaConfig } from '../data/remoteConfig';
import { saveSettings as saveSettingsDoc, subscribeSettings } from '../data/repo';
import type { SettingsDoc } from '../data/schema';
import { getTizaApp } from '../firebase';

/** What every page knows about the session. */
export interface Session {
  user: TizaUser | null;
  config: TizaConfig;
  settings: SettingsDoc; // the saved ones, or the defaults if the teacher has not saved any yet
  // The saved preference arrived (or that there is none: from the server; in the demo, also from the cache) and its
  // listener did not fail
  settingsLoaded: boolean;
  deviceId: string;
  online: boolean; // the app's connection (connectivity.ts): navigator.onLine and what the session saw of the network
  saveSettings(patch: Partial<SettingsDoc>): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

const IMAGE_PREFERENCES: readonly SettingsDoc['imagePreference'][] = ['devices_only', 'auto', 'cloud'];

/** The browser's language: Spanish if `navigator.language` starts with "es", English if not. */
function browserLanguage(): SettingsDoc['uiLanguage'] {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('es') ? 'es' : 'en';
}

/**
 * The saved settings, field by field. A field that is absent or has a value that does not fit takes its default value:
 * "Automatic" for the images, and for the language, `fallbackLang`.
 */
function withDefaults(saved: Partial<SettingsDoc> | null, fallbackLang: SettingsDoc['uiLanguage']): SettingsDoc {
  const imagePreference = saved?.imagePreference;
  const uiLanguage = saved?.uiLanguage;
  return {
    imagePreference: imagePreference && IMAGE_PREFERENCES.includes(imagePreference) ? imagePreference : 'auto',
    uiLanguage: uiLanguage === 'en' || uiLanguage === 'es' ? uiLanguage : fallbackLang,
  };
}

/** Initializes Firebase. Returns null, or the reason it could not (the web/.env.local configuration is missing). */
function startFirebase(): string | null {
  try {
    getTizaApp();
    return null;
  } catch (error) {
    console.error('Tiza could not start', error);
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Listens to the user, the Remote Config configuration and the user's settings, and offers them with `useSession`. It
 * shows nothing until Auth announces the first user (or that there is none), so no page sees a "no user" that later
 * changes.
 *
 * `settingsLoaded` says whether `settings` are already the user's: false until their listener brings the saved
 * settings (from the cache, with the image preference, or from the server) or the server says there are none, and false
 * again if that listener fails (Firestore does not notify again). A "there are none" from the cache is not enough: when
 * starting offline, the cache may not have the settings that the teacher saved on another device; nor is a cache
 * document without the image preference, like the one an offline language change leaves. What the server said still
 * holds if the connection later drops and the cache reports the same. In the demo (the anonymous account), on the other
 * hand, any snapshot of the cache is enough, also a "there are none" (task 2b): that account lives only in this
 * browser, so no one could have saved a preference for it on another device, and with Firestore down a reload does not
 * leave it on "Only my devices". The router does not read in the cloud while it is false.
 *
 * Settings: each field the account did not save takes its default value, "Automatic" for the images and, for the
 * language, the last one chosen in this tab (on the sign-in screen or with another account) or the browser's. The image
 * preference never passes from one account to another. `saveSettings` writes only the fields that change, with merge,
 * so it never overwrites a saved field that this device has not read yet, and the defaults are not written until the
 * teacher changes something. Without a user, it only changes this tab's language.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<TizaUser | null | undefined>(undefined);
  const [config, setConfig] = useState<TizaConfig>(CONFIG_DEFAULTS);
  const [startError] = useState(startFirebase);
  // `synced`: some snapshot of `uid`'s settings came from the server, not from the local cache. `failed`: its listener
  // failed; `doc` and `synced` stay as they were.
  const [saved, setSaved] = useState<{ uid: string; doc: Partial<SettingsDoc> | null; synced: boolean; failed: boolean } | null>(null);
  const [localLang, setLocalLang] = useState(browserLanguage);
  const [deviceId] = useState(getDeviceId);
  const online = useSyncExternalStore(subscribeConnectivity, isOnline, () => true);

  useEffect(() => {
    if (startError) return undefined;
    const stopUser = subscribeUser(setUser);
    const stopConfig = subscribeConfig(setConfig);
    return () => {
      stopUser();
      stopConfig();
    };
  }, [startError]);

  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!uid) return undefined;
    return subscribeSettings(
      uid,
      (doc, fromCache) => setSaved((prev) => ({ uid, doc, synced: !fromCache || (prev?.uid === uid && prev.synced), failed: false })),
      () => setSaved((prev) => (prev?.uid === uid ? { ...prev, failed: true } : { uid, doc: null, synced: false, failed: true })),
    );
  }, [uid]);

  // The settings read are valid only for the user who read them: when switching accounts they are not mixed.
  const savedDoc = saved && saved.uid === uid ? saved.doc : null;
  const settings = useMemo(() => withDefaults(savedDoc, localLang), [savedDoc, localLang]);
  // A cache document counts only if it brings the image preference, the one the router uses: an offline write from this
  // device (for example, only the language) is not the saved preference. In the demo any cache snapshot counts, also a
  // "there are none" (task 2b): the anonymous account lives only in this browser.
  const demo = user?.isAnonymous === true;
  const settingsLoaded = saved !== null && saved.uid === uid && !saved.failed && (saved.synced || demo || saved.doc?.imagePreference !== undefined);

  const saveSettings = useCallback(
    async (patch: Partial<SettingsDoc>) => {
      if (patch.uiLanguage) setLocalLang(patch.uiLanguage);
      if (uid) await saveSettingsDoc(uid, patch);
    },
    [uid],
  );

  const session = useMemo<Session | null>(
    () => (user === undefined ? null : { user, config, settings, settingsLoaded, deviceId, online, saveSettings }),
    [user, config, settings, settingsLoaded, deviceId, online, saveSettings],
  );

  if (startError) {
    return (
      <div className="tz-app tz-boot">
        <p role="alert">{startError}</p>
      </div>
    );
  }
  if (!session) return <div className="tz-app tz-boot" aria-busy="true" />;
  return <SessionContext value={session}>{children}</SessionContext>;
}

/** The current session. Only inside SessionProvider. */
// oxlint-disable-next-line react/only-export-components -- a hook next to its provider: when editing it, the whole page reloads
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession needs a SessionProvider above it');
  return session;
}
