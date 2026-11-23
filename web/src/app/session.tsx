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

/** Lo que toda página sabe de la sesión. */
export interface Session {
  user: TizaUser | null;
  config: TizaConfig;
  settings: SettingsDoc; // los guardados, o los por defecto si el docente todavía no guardó ninguno
  settingsLoaded: boolean; // llegó la preferencia guardada (o que no hay: del servidor; en la demo, también de la caché) y su oyente no falló
  deviceId: string;
  online: boolean; // la conexión de la app (connectivity.ts): navigator.onLine y lo que la sesión vio de la red
  saveSettings(patch: Partial<SettingsDoc>): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

const IMAGE_PREFERENCES: readonly SettingsDoc['imagePreference'][] = ['devices_only', 'auto', 'cloud'];

/** El idioma del navegador: español si `navigator.language` empieza con "es", inglés si no. */
function browserLanguage(): SettingsDoc['uiLanguage'] {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('es') ? 'es' : 'en';
}

/**
 * Los ajustes guardados, campo por campo. Un campo ausente o con un valor que no corresponde toma su valor por
 * defecto: "Automático" para las imágenes, y para el idioma, `fallbackLang`.
 */
function withDefaults(saved: Partial<SettingsDoc> | null, fallbackLang: SettingsDoc['uiLanguage']): SettingsDoc {
  const imagePreference = saved?.imagePreference;
  const uiLanguage = saved?.uiLanguage;
  return {
    imagePreference: imagePreference && IMAGE_PREFERENCES.includes(imagePreference) ? imagePreference : 'auto',
    uiLanguage: uiLanguage === 'en' || uiLanguage === 'es' ? uiLanguage : fallbackLang,
  };
}

/** Inicializa Firebase. Devuelve null, o el motivo por el que no se pudo (falta la configuración de web/.env.local). */
function startFirebase(): string | null {
  try {
    getTizaApp();
    return null;
  } catch (error) {
    console.error('Tiza no pudo arrancar', error);
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Escucha el usuario, la configuración de Remote Config y los ajustes del usuario, y los ofrece con `useSession`.
 * No muestra nada hasta que Auth avisa el primer usuario (o que no hay), así ninguna página ve un "sin usuario" que
 * después cambia.
 *
 * `settingsLoaded` dice si `settings` ya son los del usuario: false hasta que su oyente trae los ajustes guardados (de
 * la caché, con la preferencia de imágenes, o del servidor) o el servidor dice que no hay, y otra vez false si ese
 * oyente falla (Firestore no vuelve a avisar). Un "no hay" de la caché no alcanza: al arrancar sin conexión, la caché
 * puede no tener los ajustes que el docente guardó en otro equipo; tampoco un documento de la caché sin la preferencia
 * de imágenes, como el que deja un cambio de idioma sin conexión. Lo que dijo el servidor sigue valiendo si después se
 * corta la conexión y la caché avisa lo mismo. En la demo (la cuenta anónima), en cambio, cualquier foto de la caché
 * alcanza, también un "no hay" (tarea 2b): esa cuenta vive solo en este navegador, así que nadie pudo guardarle una
 * preferencia en otro equipo, y con Firestore caído una recarga no la deja en "Solo mis dispositivos". El enrutador no
 * lee en la nube mientras es false.
 *
 * Ajustes: cada campo que la cuenta no guardó vale su valor por defecto, "Automático" para las imágenes y, para el
 * idioma, el último que se eligió en esta pestaña (en la pantalla de ingreso o con otra cuenta) o el del navegador.
 * La preferencia de imágenes nunca pasa de una cuenta a otra. `saveSettings` escribe solo los campos que cambian, con
 * merge, así nunca pisa un campo guardado que este equipo todavía no leyó, y los por defecto no se escriben hasta que
 * el docente cambia algo. Sin usuario, solo cambia el idioma de esta pestaña.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<TizaUser | null | undefined>(undefined);
  const [config, setConfig] = useState<TizaConfig>(CONFIG_DEFAULTS);
  const [startError] = useState(startFirebase);
  // `synced`: alguna foto de los ajustes de `uid` vino del servidor, no de la caché local. `failed`: su oyente falló;
  // `doc` y `synced` quedan como estaban.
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

  // Los ajustes leídos valen solo para el usuario que los leyó: al cambiar de cuenta no se mezclan.
  const savedDoc = saved && saved.uid === uid ? saved.doc : null;
  const settings = useMemo(() => withDefaults(savedDoc, localLang), [savedDoc, localLang]);
  // Un documento de la caché cuenta solo si trae la preferencia de imágenes, la que usa el enrutador: una escritura de
  // este equipo sin conexión (por ejemplo, solo el idioma) no es la preferencia guardada. En la demo cuenta cualquier
  // foto de la caché, también un "no hay" (tarea 2b): la cuenta anónima vive solo en este navegador.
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

/** La sesión vigente. Solo dentro de SessionProvider. */
// oxlint-disable-next-line react/only-export-components -- un hook junto a su proveedor: al editarlo, la página se recarga entera
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession necesita un SessionProvider más arriba');
  return session;
}
