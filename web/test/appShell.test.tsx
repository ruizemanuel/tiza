// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TizaUser } from '../src/data/auth';
import { markReachable, markUnreachable } from '../src/data/connectivity';
import { CONFIG_DEFAULTS } from '../src/data/remoteConfig';
import type { SettingsDoc } from '../src/data/schema';

/*
 * La app entera (sesión, rutas y marco) con la capa de datos simulada: Auth, Remote Config, los ajustes y el ticket
 * los entrega la prueba cuando quiere. La conexión real se comprueba en el navegador.
 */
const h = vi.hoisted(() => ({
  firstUser: null as TizaUser | null,
  userCb: null as null | ((u: TizaUser | null) => void),
  configCb: null as null | ((c: unknown) => void),
  settingsCbs: new Map<string, (s: Partial<SettingsDoc> | null, fromCache: boolean) => void>(),
  settingsErrs: new Map<string, () => void>(),
  stored: new Map<string, Partial<SettingsDoc>>(),
  writes: [] as [string, Partial<SettingsDoc>][],
  writeErrCb: null as null | ((e: unknown) => void),
  ticket: undefined as unknown,
  ticketCbs: new Set<(t: unknown) => void>(),
  ticketIds: [] as string[],
  heartbeats: [] as string[],
  nextGoogleUser: null as TizaUser | null,
  demoSignIns: 0,
  signOuts: 0,
  seeded: [] as string[],
  seedFails: false,
  retention: [] as unknown[][],
  swWaiting: null as null | ((waiting: boolean) => void),
  swOptions: null as null | { immediate?: boolean; onNeedReload?: () => void; onRegisterError?: (error: unknown) => void },
  resultsChunkFails: false,
  swUpdates: [] as unknown[],
}));

vi.mock('../src/firebase', () => ({ getTizaApp: () => ({}) }));
vi.mock('../src/data/auth', () => ({
  subscribeUser: (cb: (u: TizaUser | null) => void) => {
    h.userCb = cb;
    cb(h.firstUser);
    return () => {};
  },
  signInWithGoogle: async () => h.userCb?.(h.nextGoogleUser),
  signInForDemo: async () => {
    h.demoSignIns++;
    h.userCb?.({ uid: 'anon', isAnonymous: true, displayName: null });
    return 'anon';
  },
  signOutUser: async () => {
    h.signOuts++;
    h.userCb?.(null);
  },
}));
// Sembrar la demo lo prueba seedDemo.test.ts: acá solo se anota para qué cuenta se sembró.
vi.mock('../src/demo/seedDemo', () => ({
  ensureDemoSeeded: async (uid: string) => {
    if (h.seedFails) throw new Error('sin red');
    h.seeded.push(uid);
    return { classId: 'demo', ticketId: 'DEM00001' };
  },
}));
// El motor de la demo busca la lectura grabada: acá no hay servidor que la sirva.
vi.mock('../src/demo/demoAssets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/demo/demoAssets')>()),
  loadRecordedReadings: async () => null,
}));
// La retención la prueba retention.test.ts: acá, cuándo la pide el marco.
vi.mock('../src/data/retention', () => ({
  runRetention: async (...args: unknown[]) => {
    h.retention.push(args);
    return 0;
  },
}));
// El service worker lo registra el complemento PWA (en desarrollo y en las pruebas no hace nada): acá la prueba dice
// cuándo hay una versión nueva esperando, y se anota cada pedido de activarla.
vi.mock('virtual:pwa-register/react', async () => {
  const { useState } = await import('react');
  return {
    useRegisterSW: (options: NonNullable<typeof h.swOptions>) => {
      const needRefresh = useState(false);
      h.swOptions = options;
      h.swWaiting = needRefresh[1];
      return {
        needRefresh,
        offlineReady: useState(false),
        updateServiceWorker: async (reload?: boolean) => {
          h.swUpdates.push(reload);
        },
      };
    },
  };
});
// Resultados se carga al abrirla (import dinámico): acá la prueba hace que su código no llegue, como en una pestaña
// vieja cuando otra activó la versión nueva y el service worker borró los chunks viejos.
vi.mock('../src/app/pages/Results', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/app/pages/Results')>();
  return {
    get Results() {
      if (h.resultsChunkFails) throw new TypeError('Failed to fetch dynamically imported module: /assets/Results-old.js');
      return real.Results;
    },
  };
});
vi.mock('../src/data/remoteConfig', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/data/remoteConfig')>()),
  subscribeConfig: (cb: (c: unknown) => void) => {
    h.configCb = cb;
    return () => {};
  },
}));
vi.mock('../src/data/device', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/data/device')>()),
  getDeviceId: () => 'dev-1',
  startHeartbeat: (uid: string, canReadLocal: () => boolean) => {
    h.heartbeats.push(`${uid}:${canReadLocal()}`);
    return () => {};
  },
}));
vi.mock('../src/data/repo', () => ({
  subscribeSettings: (uid: string, cb: (s: Partial<SettingsDoc> | null, fromCache: boolean) => void, onError?: () => void) => {
    h.settingsCbs.set(uid, cb);
    if (onError) h.settingsErrs.set(uid, onError);
    return () => h.settingsCbs.delete(uid);
  },
  // Como Firestore con merge: la caché local junta lo que ya tenía con lo escrito y avisa enseguida.
  saveSettings: async (uid: string, patch: Partial<SettingsDoc>) => {
    h.writes.push([uid, patch]);
    const merged = { ...h.stored.get(uid), ...patch };
    h.stored.set(uid, merged);
    h.settingsCbs.get(uid)?.(merged, true);
  },
  subscribeWriteErrors: (cb: (e: unknown) => void) => {
    h.writeErrCb = cb;
    return () => {};
  },
  // El inicio lista los cursos (y la cola del motor de lectura parte de ellos): acá, ninguno.
  subscribeClasses: (_uid: string, cb: (classes: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  // Las tiras y las lecturas de un ticket: ninguna.
  subscribeSlips: (_uid: string, _ticketId: string, cb: (slips: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  subscribeReadings: (_uid: string, _ticketId: string, cb: (batches: unknown[], dropped: number) => void) => {
    cb([], 0);
    return () => {};
  },
  // Los equipos del docente, para el enrutador: ninguno todavía.
  subscribeDevices: (_uid: string, cb: (devices: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  // Como Firestore: cada escucha recibe lo último que hay (si hay algo) y después cada lectura nueva.
  subscribeTicket: (_uid: string, ticketId: string, cb: (t: unknown) => void) => {
    h.ticketIds.push(ticketId);
    h.ticketCbs.add(cb);
    if (h.ticket !== undefined) cb(h.ticket);
    return () => h.ticketCbs.delete(cb);
  },
}));

const { App } = await import('../src/app/App');
const { SessionProvider, useSession } = await import('../src/app/session');

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

/** Monta la app como main.tsx: /lab aparte y todo lo demás en App. */
function start(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/lab" element={<p>LAB</p>} />
        <Route path="*" element={<App />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const where = () => screen.getByTestId('where').textContent;

/** Llega una lectura nueva del ticket, a todas las escuchas. */
function deliverTicket(ticket: unknown) {
  h.ticket = ticket;
  act(() => {
    for (const cb of [...h.ticketCbs]) cb(ticket);
  });
}

/** Llega la primera lectura (o una nueva) de los ajustes guardados del usuario: del servidor, o de la caché local. */
function deliverSettings(uid: string, doc: Partial<SettingsDoc> | null, fromCache = false) {
  if (doc) h.stored.set(uid, doc);
  else h.stored.delete(uid);
  act(() => h.settingsCbs.get(uid)?.(doc, fromCache));
}

const radio = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;

function setNavigator(field: 'language' | 'onLine', value: string | boolean) {
  Object.defineProperty(navigator, field, { value, configurable: true });
}

beforeEach(() => {
  h.firstUser = null;
  h.nextGoogleUser = null;
  h.settingsCbs.clear();
  h.settingsErrs.clear();
  h.stored.clear();
  h.writes = [];
  h.ticket = undefined;
  h.ticketCbs.clear();
  h.ticketIds = [];
  h.heartbeats = [];
  h.demoSignIns = 0;
  h.signOuts = 0;
  h.seeded = [];
  h.seedFails = false;
  h.retention = [];
  h.swWaiting = null;
  h.swOptions = null;
  h.swUpdates = [];
  h.resultsChunkFails = false;
  setNavigator('language', 'en-US');
  setNavigator('onLine', true);
});
afterEach(() => {
  cleanup();
  markReachable();
});

describe('sesión: settingsLoaded (M1)', () => {
  function Loaded() {
    const { settingsLoaded, settings, saveSettings } = useSession();
    return (
      <>
        <output data-testid="loaded">{`${settingsLoaded} ${settings.imagePreference}`}</output>
        <button onClick={() => void saveSettings({ uiLanguage: 'es' })}>es</button>
      </>
    );
  }
  const loaded = () => screen.getByTestId('loaded').textContent;

  it('false hasta que llegan los ajustes del usuario (también si no guardó ninguno); false otra vez si su oyente falla', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    render(
      <SessionProvider>
        <Loaded />
      </SessionProvider>,
    );
    expect(loaded()).toBe('false auto');
    deliverSettings('u1', null);
    expect(loaded()).toBe('true auto');
    deliverSettings('u1', { imagePreference: 'devices_only' });
    expect(loaded()).toBe('true devices_only');
    act(() => h.settingsErrs.get('u1')?.());
    expect(loaded()).toBe('false devices_only');
  });

  it('con otra cuenta, los ajustes de la anterior no cuentan como cargados', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    render(
      <SessionProvider>
        <Loaded />
      </SessionProvider>,
    );
    deliverSettings('u1', { imagePreference: 'cloud' });
    expect(loaded()).toBe('true cloud');
    act(() => h.userCb?.({ uid: 'u2', isAnonymous: false, displayName: null }));
    expect(loaded()).toBe('false auto');
    deliverSettings('u2', null);
    expect(loaded()).toBe('true auto');
  });

  /** La sesión de `u1`, sin ajustes leídos todavía. */
  function startSession() {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    render(
      <SessionProvider>
        <Loaded />
      </SessionProvider>,
    );
  }

  // Al arrancar sin conexión, la caché puede decir que no hay ajustes aunque el docente guardó "Solo mis equipos" en
  // otro equipo: solo el servidor sabe que no hay.
  it('un "no existe" que viene de la caché no da los ajustes por cargados', () => {
    startSession();
    deliverSettings('u1', null, true);
    expect(loaded()).toBe('false auto');
  });

  it('un "no existe" del servidor sí', () => {
    startSession();
    deliverSettings('u1', null, true);
    deliverSettings('u1', null, false);
    expect(loaded()).toBe('true auto');
  });

  it('ajustes guardados que vienen de la caché sí', () => {
    startSession();
    deliverSettings('u1', { imagePreference: 'devices_only' }, true);
    expect(loaded()).toBe('true devices_only');
  });

  // Al cortarse la conexión, el oyente (que escucha los cambios de metadatos) avisa otra vez el "no existe", ahora de
  // la caché: lo que dijo el servidor sigue valiendo.
  it('un "no existe" del servidor sigue valiendo cuando después la caché avisa lo mismo', () => {
    startSession();
    deliverSettings('u1', null, false);
    deliverSettings('u1', null, true);
    expect(loaded()).toBe('true auto');
  });

  // Sin conexión, el docente cambia el idioma: la caché muestra lo que este equipo escribió, `{ uiLanguage }`, sin la
  // preferencia de imágenes que pudo guardar en otro equipo. Hasta que conteste el servidor, no cuenta como cargados.
  it('una escritura local que no trae la preferencia de imágenes no da los ajustes por cargados', async () => {
    startSession();
    deliverSettings('u1', null, true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'es' })));
    expect(h.writes).toEqual([['u1', { uiLanguage: 'es' }]]);
    expect(loaded()).toBe('false auto');
    deliverSettings('u1', { uiLanguage: 'es', imagePreference: 'devices_only' }, false);
    expect(loaded()).toBe('true devices_only');
  });

  // Tarea 2b: la cuenta anónima de la demo vive solo en este navegador, así que nadie pudo guardarle una preferencia en
  // otro equipo: lo que muestra la caché es todo lo que tiene. Con Firestore caído, recargar la demo ya no la deja en
  // "Solo mis dispositivos" (ni con "Ningún equipo puede leer").
  /** La sesión de la demo (la cuenta anónima), sin ajustes leídos todavía. */
  function startDemoSession() {
    h.firstUser = { uid: 'anon', isAnonymous: true, displayName: null };
    render(
      <SessionProvider>
        <Loaded />
      </SessionProvider>,
    );
  }

  it('demo session: a cached "no settings" counts as loaded', () => {
    startDemoSession();
    expect(loaded()).toBe('false auto');
    deliverSettings('anon', null, true);
    expect(loaded()).toBe('true auto');
  });

  it('non-demo session: a cached "no settings" still does not', () => {
    startSession();
    deliverSettings('u1', null, true);
    expect(loaded()).toBe('false auto');
  });

  it('demo session: a cached document without the image preference (a language change of this browser) also counts as loaded; a failing listener still does not', async () => {
    startDemoSession();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'es' })));
    expect(h.writes).toEqual([['anon', { uiLanguage: 'es' }]]);
    expect(loaded()).toBe('true auto');
    act(() => h.settingsErrs.get('anon')?.());
    expect(loaded()).toBe('false auto');
  });
});

describe('sesión: ajustes', () => {
  it('sin ajustes guardados: "Automático" y el idioma del navegador, sin escribir nada', () => {
    setNavigator('language', 'es-AR');
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/settings');
    deliverSettings('u1', null);
    expect(radio(/Automático/).checked).toBe(true);
    expect(radio('Español').checked).toBe(true);
    expect(document.documentElement.lang).toBe('es');
    expect(h.writes).toEqual([]);
  });

  it('la preferencia de imágenes de una cuenta no pasa a la siguiente en la misma pestaña', async () => {
    start('/demo');
    await act(async () => fireEvent.click(screen.getByText('Try Tiza without an account')));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    act(() => {
      fireEvent.click(screen.getByText('Settings'));
    });
    deliverSettings('anon', null);
    await act(async () => fireEvent.click(radio(/^Cloud/)));
    expect(radio(/^Cloud/).checked).toBe(true);

    await act(async () => fireEvent.click(screen.getByText('Sign out')));
    expect(where()).toBe('/signin');
    h.nextGoogleUser = { uid: 'google-2', isAnonymous: false, displayName: 'Otra Persona' };
    await act(async () => fireEvent.click(screen.getByText('Sign in with Google')));
    expect(where()).toBe('/settings');
    deliverSettings('google-2', null);

    expect(radio(/Automatic/).checked).toBe(true);
    await act(async () => fireEvent.click(radio('Español')));
    expect(h.writes.filter(([uid]) => uid === 'google-2')).toEqual([['google-2', { uiLanguage: 'es' }]]);
  });

  it('un cambio antes de la primera lectura de los ajustes escribe solo ese campo', async () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/settings');
    await act(async () => fireEvent.click(radio('Español')));
    expect(h.writes).toEqual([['u1', { uiLanguage: 'es' }]]);
  });

  it('con ajustes guardados, cada cambio escribe solo el campo que cambió', async () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: 'Ema Ruiz' };
    start('/settings');
    deliverSettings('u1', { imagePreference: 'devices_only', uiLanguage: 'en' });
    expect(radio(/Only my devices/).checked).toBe(true);
    await act(async () => fireEvent.click(radio(/^Cloud/)));
    expect(screen.getByText('Saved')).toBeTruthy();
    await act(async () => fireEvent.click(radio('Español')));
    expect(screen.getByText('Guardado')).toBeTruthy();
    expect(h.writes).toEqual([
      ['u1', { imagePreference: 'cloud' }],
      ['u1', { uiLanguage: 'es' }],
    ]);
    expect(radio(/^Nube/).checked).toBe(true);
  });

  it('un documento con un campo que falta o no corresponde toma el valor por defecto de ese campo', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/settings');
    deliverSettings('u1', { imagePreference: 'everywhere' as SettingsDoc['imagePreference'] });
    expect(radio(/Automatic/).checked).toBe(true);
    expect(radio('English').checked).toBe(true);
  });

  it('en la pantalla de ingreso, cambiar el idioma no escribe nada', () => {
    setNavigator('language', 'es-AR');
    start('/');
    expect(screen.getByText('Ingresar con Google')).toBeTruthy();
    fireEvent.click(screen.getByText('English'));
    expect(screen.getByText('Sign in with Google')).toBeTruthy();
    expect(h.writes).toEqual([]);
  });
});

describe('marco: retención', () => {
  it('corre una vez por usuario y carga de la página, con los días y la política de la configuración', async () => {
    h.firstUser = { uid: 'ret-1', isAnonymous: false, displayName: null };
    start('/');
    await waitFor(() => expect(h.retention).toHaveLength(1));
    const [uid, now, opts] = h.retention[0];
    expect([uid, typeof now, opts]).toEqual(['ret-1', 'number', { retentionDays: 7, policy: { arbiterAutoAccept: false } }]);
    cleanup();
    start('/settings');
    await act(async () => {});
    expect(h.retention).toHaveLength(1);
    // Otra cuenta en la misma carga: también.
    act(() => h.userCb?.({ uid: 'ret-2', isAnonymous: true, displayName: null }));
    await waitFor(() => expect(h.retention.map(([u]) => u)).toEqual(['ret-1', 'ret-2']));
  });

  it('sin usuario no corre; sin conexión espera a que vuelva', async () => {
    start('/signin');
    await act(async () => {});
    expect(h.retention).toEqual([]);
    cleanup();
    setNavigator('onLine', false);
    h.firstUser = { uid: 'ret-3', isAnonymous: false, displayName: null };
    start('/');
    await act(async () => {});
    expect(h.retention).toEqual([]);
    setNavigator('onLine', true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(h.retention.map(([u]) => u)).toEqual(['ret-3']));
  });
});

describe('rutas', () => {
  it('sin usuario, una ruta del producto va a /signin; /lab y /demo no piden ingreso', () => {
    start('/settings');
    expect(where()).toBe('/signin');
    cleanup();
    start('/lab');
    expect(screen.getByText('LAB')).toBeTruthy();
    cleanup();
    start('/demo');
    expect(where()).toBe('/demo');
    expect(screen.getByRole('heading', { name: 'Demo' })).toBeTruthy();
  });

  it('"Probar la demo" solo lleva a /demo; ahí un botón entra con la cuenta anónima, siembra y abre la captura del ticket de la demo', async () => {
    start('/signin');
    fireEvent.click(screen.getByText('Try the demo'));
    expect(where()).toBe('/demo');
    expect(h.demoSignIns).toBe(0);
    expect(screen.getByText(/A sample class of 14 students with fictional names/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Tiza without an account' })));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    expect(h.demoSignIns).toBe(1);
    expect(h.seeded).toEqual(['anon']);
    // Sin la marca de lectura local, la capacidad se conoce enseguida: no disponible.
    await waitFor(() => expect(h.heartbeats).toContain('anon:false'));
    expect(h.heartbeats).not.toContain('anon:true');
  });

  it('/demo con la cuenta anónima ya abierta sigue con ella, sin otro ingreso', async () => {
    h.firstUser = { uid: 'anon-2', isAnonymous: true, displayName: null };
    start('/demo');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue the demo' })));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    expect(h.demoSignIns).toBe(0);
    expect(h.seeded).toEqual(['anon-2']);
  });

  it('/demo con Google: lo dice, sale de la cuenta y siembra solo en la de invitado', async () => {
    h.firstUser = { uid: 'g1', isAnonymous: false, displayName: 'Ema Ruiz' };
    start('/demo');
    expect(screen.getByText(/The demo runs in a separate guest session/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign out and start the demo' })));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    expect([h.signOuts, h.demoSignIns]).toEqual([1, 1]);
    expect(h.seeded).toEqual(['anon']);
  });

  it('/demo sin conexión o si falla la siembra: un aviso en llano y el detalle en la consola', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    setNavigator('onLine', false);
    start('/demo');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Tiza without an account' })));
    expect(screen.getByRole('alert').textContent).toBe('The demo needs a connection to start.');
    expect(h.demoSignIns).toBe(0);
    setNavigator('onLine', true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    h.seedFails = true;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Tiza without an account' })));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The sample class could not be prepared. Try again.'));
    expect(where()).toBe('/demo');
    expect(String(consoleError.mock.calls.at(-1)?.[0])).toContain('No se pudo preparar el curso de la demo');
    consoleError.mockRestore();
  });

  it('pestañas del ticket: un borrador muestra solo edit, uno aprobado todas; revisar se carga al abrirla', async () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/ticket/ABCD1234');
    deliverTicket({ topic: 'Fractions', grade: '5', status: 'draft' });
    expect(where()).toBe('/ticket/ABCD1234/edit');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Fractions');
    const tabs = () => [...document.querySelectorAll('.tz-tabs a')];
    expect(tabs().map((a) => a.textContent)).toEqual(['Edit']);
    deliverTicket({ topic: 'Fractions', grade: '5', status: 'approved' });
    expect(tabs().map((a) => a.textContent)).toEqual(['Edit', 'Print', 'Capture', 'Read', 'Review', 'Results', 'Act']);
    fireEvent.click(tabs()[4]);
    expect(where()).toBe('/ticket/ABCD1234/review');
    expect(await screen.findByText('Nothing left to review.')).toBeTruthy();
  });

  it('/ticket/new no es un ticket, y una ruta desconocida vuelve al inicio', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/ticket/new');
    expect(h.ticketIds).toEqual([]);
    expect(screen.getByRole('heading', { name: 'New ticket' })).toBeTruthy();
    cleanup();
    start('/nope/x');
    expect(where()).toBe('/');
  });
});

describe('marco: avisos', () => {
  it('el aviso de la demo, en toda la app, solo con la cuenta anónima', () => {
    h.firstUser = { uid: 'anon-3', isAnonymous: true, displayName: null };
    start('/');
    const banner = screen.getByText(/^Demo: a sample class with fictional names/);
    expect(banner.textContent).toContain('when your daily limit or the shared daily quota runs out');
    expect(banner.textContent).toContain("labelled 'Recorded reading'. You can also create a new ticket.");
    cleanup();
    h.firstUser = { uid: 'g2', isAnonymous: false, displayName: null };
    start('/');
    expect(screen.queryByText(/^Demo: a sample class/)).toBeNull();
  });

  it('imágenes en la nube apagadas para todo el proyecto', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    expect(screen.queryByText(/Cloud images are off/)).toBeNull();
    act(() => h.configCb?.({ ...CONFIG_DEFAULTS, cloudImagesEnabled: false }));
    expect(screen.getByText(/Cloud images are off for the whole project/)).toBeTruthy();
  });

  it('un rechazo del servidor: aviso sin códigos que se puede cerrar, y el detalle en la consola', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => h.writeErrCb?.({ op: 'saveTicket', path: 'users/u1/tickets/x', code: 'permission-denied', message: 'm' }));
    expect(screen.getByRole('alert').textContent).toContain('A change could not be saved. Sign in again or reload the page.');
    expect(screen.getByRole('alert').textContent).not.toContain('permission-denied');
    expect(String(consoleError.mock.calls[0]?.[0])).toContain('permission-denied');
    consoleError.mockRestore();
    fireEvent.click(screen.getByText('Dismiss'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sin conexión, y de vuelta', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    setNavigator('onLine', false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByText('No connection: changes stay on this device until the connection is back.')).toBeTruthy();
    setNavigator('onLine', true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByText(/No connection: changes stay/)).toBeNull();
  });

  it('un corte que navigator.onLine no ve (una llamada falló por la red) muestra el mismo aviso, hasta que algo llega al servidor', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => markUnreachable());
    expect(screen.getByText('No connection: changes stay on this device until the connection is back.')).toBeTruthy();
    act(() => markReachable());
    expect(screen.queryByText(/No connection: changes stay/)).toBeNull();
  });

  it('en español, el aviso sin conexión', () => {
    setNavigator('language', 'es-AR');
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => markUnreachable());
    expect(screen.getByText('Sin conexión: los cambios quedan en este equipo hasta que vuelva la conexión.')).toBeTruthy();
    act(() => markReachable());
  });
});

describe('marco: una versión nueva de la app', () => {
  const NOTICE = 'A new version of Tiza is ready.';

  it('sin versión esperando no hay aviso; con una, el aviso ofrece Recargar y no recarga solo', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    expect(screen.queryByText(NOTICE)).toBeNull();
    // El registro se hace al terminar de cargar la página, sin competir con ella.
    expect(h.swOptions?.immediate).toBe(false);
    act(() => h.swWaiting?.(true));
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(h.swUpdates).toEqual([]);
  });

  it('Recargar pide activar la versión nueva (con recarga de la página)', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(h.swUpdates).toEqual([true]);
  });

  it('Cerrar oculta el aviso y no activa nada', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(h.swUpdates).toEqual([]);
  });

  it('en español', () => {
    setNavigator('language', 'es-AR');
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    expect(screen.getByText('Hay una versión nueva de Tiza.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(h.swUpdates).toEqual([true]);
  });

  it('si el registro falla, solo va a la consola', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => h.swOptions?.onRegisterError?.(new Error('registro')));
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    consoleError.mockRestore();
  });

  it('varias pestañas: onNeedReload recarga solo la pestaña donde se pulsó Recargar', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    // El complemento llama a onNeedReload cuando la versión nueva toma el control, sin que nadie lo pida en esta pestaña.
    expect(h.swOptions?.onNeedReload).toBeTypeOf('function');
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(h.swUpdates).toEqual([true]);
    expect(reload).not.toHaveBeenCalled();
    act(() => h.swOptions?.onNeedReload?.());
    expect(reload).toHaveBeenCalledTimes(1);
    reload.mockRestore();
  });

  it('varias pestañas: sin haber pulsado Recargar acá, no se recarga y el aviso vuelve aunque se haya cerrado', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    // Otra pestaña activó la versión nueva.
    act(() => h.swOptions?.onNeedReload?.());
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    // Cerrarlo vale hasta que otra pestaña vuelva a cambiar algo.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    // Y si el aviso reaparece, Recargar recarga sin pedir nada al service worker (ya no hay uno esperando).
    act(() => h.swOptions?.onNeedReload?.());
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(h.swUpdates).toEqual([]);
    reload.mockRestore();
  });

  it('varias pestañas: una pestaña que nunca vio la versión esperando también muestra el aviso', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swOptions?.onNeedReload?.());
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('una pestaña vieja que abre una página cuyo código ya no está: el aviso de la otra pestaña en lugar de la página, y el marco sigue', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/ticket/ABCD1234');
    deliverTicket({ topic: 'Fractions', grade: '5', status: 'approved' });
    h.resultsChunkFails = true;
    const tabs = () => [...document.querySelectorAll('.tz-tabs a')];
    fireEvent.click(tabs()[5]);
    expect(where()).toBe('/ticket/ABCD1234/results');
    const notice = await screen.findByText('Tiza was updated in another tab. Reload to continue.');
    expect(notice.closest('[role="alert"]')).toBeTruthy();
    // El marco, el título del ticket y las pestañas siguen montados.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Fractions');
    expect(tabs()).toHaveLength(7);
    expect(screen.getByText('Settings')).toBeTruthy();
    // Nada se recarga solo; Recargar lo hace a mano.
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    // Otra pestaña del ticket carga: la falla de una página no sigue en la siguiente.
    h.resultsChunkFails = false;
    fireEvent.click(tabs()[4]);
    expect(await screen.findByText('Nothing left to review.')).toBeTruthy();
    expect(screen.queryByText(/updated in another tab/)).toBeNull();
    consoleError.mockRestore();
    reload.mockRestore();
  });

});
