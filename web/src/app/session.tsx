import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { subscribeUser } from '../data/auth';
import type { TizaUser } from '../data/auth';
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
  deviceId: string;
  online: boolean;
  saveSettings(patch: Partial<SettingsDoc>): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

const IMAGE_PREFERENCES: readonly SettingsDoc['imagePreference'][] = ['devices_only', 'auto', 'cloud'];

/** El idioma del navegador: español si `navigator.language` empieza con "es", inglés si no. */
function browserLanguage(): SettingsDoc['uiLanguage'] {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('es') ? 'es' : 'en';
}

/** Los ajustes guardados, campo por campo; un campo ausente o con un valor que no corresponde toma el de `fallback`. */
function withDefaults(saved: SettingsDoc | null, fallback: SettingsDoc): SettingsDoc {
  return {
    imagePreference: saved && IMAGE_PREFERENCES.includes(saved.imagePreference) ? saved.imagePreference : fallback.imagePreference,
    uiLanguage: saved?.uiLanguage === 'en' || saved?.uiLanguage === 'es' ? saved.uiLanguage : fallback.uiLanguage,
  };
}

function subscribeOnline(cb: () => void): () => void {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}

const isOnline = () => navigator.onLine;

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
 * después cambia. Sin ajustes guardados valen los por defecto: imágenes en "Automático" y el idioma del navegador.
 * Los por defecto no se escriben en Firestore hasta que el docente cambia algo. Sin usuario, `saveSettings` cambia
 * solo los ajustes de esta página (por ejemplo, el idioma de la pantalla de ingreso).
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<TizaUser | null | undefined>(undefined);
  const [config, setConfig] = useState<TizaConfig>(CONFIG_DEFAULTS);
  const [startError] = useState(startFirebase);
  const [saved, setSaved] = useState<{ uid: string; doc: SettingsDoc | null } | null>(null);
  const [local, setLocal] = useState<SettingsDoc>(() => ({ imagePreference: 'auto', uiLanguage: browserLanguage() }));
  const [deviceId] = useState(getDeviceId);
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);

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
    return subscribeSettings(uid, (doc) => setSaved({ uid, doc }));
  }, [uid]);

  // Los ajustes leídos valen solo para el usuario que los leyó: al cambiar de cuenta no se mezclan.
  const savedDoc = saved && saved.uid === uid ? saved.doc : null;
  const settings = useMemo(() => withDefaults(savedDoc, local), [savedDoc, local]);

  const saveSettings = useCallback(
    async (patch: Partial<SettingsDoc>) => {
      const next = { ...settings, ...patch };
      setLocal(next);
      if (uid) await saveSettingsDoc(uid, next);
    },
    [settings, uid],
  );

  const session = useMemo<Session | null>(
    () => (user === undefined ? null : { user, config, settings, deviceId, online, saveSettings }),
    [user, config, settings, deviceId, online, saveSettings],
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
