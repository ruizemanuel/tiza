// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TizaUser } from '../src/data/auth';
import { markReachable, markUnreachable } from '../src/data/connectivity';
import { CONFIG_DEFAULTS } from '../src/data/remoteConfig';
import type { SettingsDoc } from '../src/data/schema';

/*
 * The whole app (session, routes and shell) with the data layer mocked: Auth, Remote Config, the settings and the
 * ticket are delivered by the test when it wants. The real connection is checked in the browser.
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
// Seeding the demo is tested by seedDemo.test.ts: here it only notes for which account it was seeded.
vi.mock('../src/demo/seedDemo', () => ({
  ensureDemoSeeded: async (uid: string) => {
    if (h.seedFails) throw new Error('no network');
    h.seeded.push(uid);
    return { classId: 'demo', ticketId: 'DEM00001' };
  },
}));
// The demo engine looks for the recorded reading: here there is no server to serve it.
vi.mock('../src/demo/demoAssets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/demo/demoAssets')>()),
  loadRecordedReadings: async () => null,
}));
// Retention is tested by retention.test.ts: here, when the shell asks for it.
vi.mock('../src/data/retention', () => ({
  runRetention: async (...args: unknown[]) => {
    h.retention.push(args);
    return 0;
  },
}));
// The service worker is registered by the PWA plugin (in development and in the tests it does nothing): here the test
// says when a new version is waiting, and each request to activate it is noted.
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
// Results loads when opened (dynamic import): here the test makes its code not arrive, as in an old tab
// when another one activated the new version and the service worker deleted the old chunks.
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
  // Like Firestore with merge: the local cache joins what it already had with what was written and notifies right away.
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
  // The home lists the classes (and the reading engine queue starts from them): here, none.
  subscribeClasses: (_uid: string, cb: (classes: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  // The slips and the readings of a ticket: none.
  subscribeSlips: (_uid: string, _ticketId: string, cb: (slips: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  subscribeReadings: (_uid: string, _ticketId: string, cb: (batches: unknown[], dropped: number) => void) => {
    cb([], 0);
    return () => {};
  },
  // The teacher's devices, for the router: none yet.
  subscribeDevices: (_uid: string, cb: (devices: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  // Like Firestore: each listener receives the latest value there is (if there is any) and then each new snapshot.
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

/** Mounts the app like main.tsx: /lab apart and everything else in App. */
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

/** A new snapshot of the ticket arrives, at all the listeners. */
function deliverTicket(ticket: unknown) {
  h.ticket = ticket;
  act(() => {
    for (const cb of [...h.ticketCbs]) cb(ticket);
  });
}

/** The first snapshot (or a new one) of the user's saved settings arrives: from the server, or from the local cache. */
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

describe('session: settingsLoaded (M1)', () => {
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

  it('false until the settings of the user arrive (also if none was saved); false again if its listener fails', () => {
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

  it('with another account, the settings of the previous one do not count as loaded', () => {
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

  /** The session of `u1`, with no settings read yet. */
  function startSession() {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    render(
      <SessionProvider>
        <Loaded />
      </SessionProvider>,
    );
  }

  // When starting offline, the cache may say there are no settings even though the teacher saved "Only my devices" on
  // another device: only the server knows there are none.
  it('a "does not exist" that comes from the cache does not count the settings as loaded', () => {
    startSession();
    deliverSettings('u1', null, true);
    expect(loaded()).toBe('false auto');
  });

  it('a "does not exist" from the server does', () => {
    startSession();
    deliverSettings('u1', null, true);
    deliverSettings('u1', null, false);
    expect(loaded()).toBe('true auto');
  });

  it('saved settings that come from the cache do', () => {
    startSession();
    deliverSettings('u1', { imagePreference: 'devices_only' }, true);
    expect(loaded()).toBe('true devices_only');
  });

  // When the connection drops, the listener (which listens to metadata changes) reports the "does not exist" again, now
  // from the cache: what the server said still holds.
  it('a "does not exist" from the server still holds when the cache later reports the same', () => {
    startSession();
    deliverSettings('u1', null, false);
    deliverSettings('u1', null, true);
    expect(loaded()).toBe('true auto');
  });

  // Offline, the teacher changes the language: the cache shows what this device wrote, `{ uiLanguage }`, without the
  // images preference that may have been saved on another device. Until the server answers, it does not count as
  // loaded.
  it('a local write that does not carry the images preference does not count the settings as loaded', async () => {
    startSession();
    deliverSettings('u1', null, true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'es' })));
    expect(h.writes).toEqual([['u1', { uiLanguage: 'es' }]]);
    expect(loaded()).toBe('false auto');
    deliverSettings('u1', { uiLanguage: 'es', imagePreference: 'devices_only' }, false);
    expect(loaded()).toBe('true devices_only');
  });

  // Task 2b: the anonymous account of the demo lives only in this browser, so nobody could have saved a preference for
  // it on another device: what the cache shows is all it has. With Firestore down, reloading the demo no longer leaves
  // it in "Only my devices" (nor with "No device can read").
  /** The demo session (the anonymous account), with no settings read yet. */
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

describe('session: settings', () => {
  it('without saved settings: "Automatic" and the browser language, without writing anything', () => {
    setNavigator('language', 'es-AR');
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/settings');
    deliverSettings('u1', null);
    expect(radio(/Automático/).checked).toBe(true);
    expect(radio('Español').checked).toBe(true);
    expect(document.documentElement.lang).toBe('es');
    expect(h.writes).toEqual([]);
  });

  it('the images preference of one account does not pass to the next one in the same tab', async () => {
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

  it('a change before the first read of the settings writes only that field', async () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/settings');
    await act(async () => fireEvent.click(radio('Español')));
    expect(h.writes).toEqual([['u1', { uiLanguage: 'es' }]]);
  });

  it('with saved settings, each change writes only the field that changed', async () => {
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

  it('a document with a field that is missing or does not match takes the default value of that field', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/settings');
    deliverSettings('u1', { imagePreference: 'everywhere' as SettingsDoc['imagePreference'] });
    expect(radio(/Automatic/).checked).toBe(true);
    expect(radio('English').checked).toBe(true);
  });

  it('on the sign-in screen, changing the language writes nothing', () => {
    setNavigator('language', 'es-AR');
    start('/');
    expect(screen.getByText('Ingresar con Google')).toBeTruthy();
    fireEvent.click(screen.getByText('English'));
    expect(screen.getByText('Sign in with Google')).toBeTruthy();
    expect(h.writes).toEqual([]);
  });
});

describe('shell: retention', () => {
  it('runs once per user and page load, with the days and the policy of the configuration', async () => {
    h.firstUser = { uid: 'ret-1', isAnonymous: false, displayName: null };
    start('/');
    await waitFor(() => expect(h.retention).toHaveLength(1));
    const [uid, now, opts] = h.retention[0];
    expect([uid, typeof now, opts]).toEqual(['ret-1', 'number', { retentionDays: 7, policy: { arbiterAutoAccept: false } }]);
    cleanup();
    start('/settings');
    await act(async () => {});
    expect(h.retention).toHaveLength(1);
    // Another account in the same load: also.
    act(() => h.userCb?.({ uid: 'ret-2', isAnonymous: true, displayName: null }));
    await waitFor(() => expect(h.retention.map(([u]) => u)).toEqual(['ret-1', 'ret-2']));
  });

  it('without a user it does not run; offline it waits for the connection to return', async () => {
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

describe('routes', () => {
  it('without a user, a product route goes to /signin; /lab and /demo do not ask for sign-in', () => {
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

  it('"Try the demo" only leads to /demo; there a button signs in with the anonymous account, seeds and opens the capture of the demo ticket', async () => {
    start('/signin');
    fireEvent.click(screen.getByText('Try the demo'));
    expect(where()).toBe('/demo');
    expect(h.demoSignIns).toBe(0);
    expect(screen.getByText(/A sample class of 14 students with fictional names/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Tiza without an account' })));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    expect(h.demoSignIns).toBe(1);
    expect(h.seeded).toEqual(['anon']);
    // Without the local reading mark, the capability is known right away: unavailable.
    await waitFor(() => expect(h.heartbeats).toContain('anon:false'));
    expect(h.heartbeats).not.toContain('anon:true');
  });

  it('/demo with the anonymous account already open continues with it, without another sign-in', async () => {
    h.firstUser = { uid: 'anon-2', isAnonymous: true, displayName: null };
    start('/demo');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue the demo' })));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    expect(h.demoSignIns).toBe(0);
    expect(h.seeded).toEqual(['anon-2']);
  });

  it('/demo with Google: it says so, signs out of the account and seeds only in the guest one', async () => {
    h.firstUser = { uid: 'g1', isAnonymous: false, displayName: 'Ema Ruiz' };
    start('/demo');
    expect(screen.getByText(/The demo runs in a separate guest session/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign out and start the demo' })));
    await waitFor(() => expect(where()).toBe('/ticket/DEM00001/capture'));
    expect([h.signOuts, h.demoSignIns]).toEqual([1, 1]);
    expect(h.seeded).toEqual(['anon']);
  });

  it('/demo offline or if the seeding fails: a notice in plain words and the detail in the console', async () => {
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
    expect(String(consoleError.mock.calls.at(-1)?.[0])).toContain('could not prepare the demo class');
    consoleError.mockRestore();
  });

  it('ticket tabs: a draft shows only edit, an approved one all of them; review loads when opened', async () => {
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

  it('/ticket/new is not a ticket, and an unknown route goes back to home', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/ticket/new');
    expect(h.ticketIds).toEqual([]);
    expect(screen.getByRole('heading', { name: 'New ticket' })).toBeTruthy();
    cleanup();
    start('/nope/x');
    expect(where()).toBe('/');
  });
});

describe('shell: notices', () => {
  it('the demo notice, in the whole app, only with the anonymous account', () => {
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

  it('cloud images off for the whole project', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    expect(screen.queryByText(/Cloud images are off/)).toBeNull();
    act(() => h.configCb?.({ ...CONFIG_DEFAULTS, cloudImagesEnabled: false }));
    expect(screen.getByText(/Cloud images are off for the whole project/)).toBeTruthy();
  });

  it('a server rejection: a notice without codes that can be dismissed, and the detail in the console', () => {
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

  it('offline, and back', () => {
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

  it('an outage that navigator.onLine does not see (a call failed because of the network) shows the same notice, until something reaches the server', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => markUnreachable());
    expect(screen.getByText('No connection: changes stay on this device until the connection is back.')).toBeTruthy();
    act(() => markReachable());
    expect(screen.queryByText(/No connection: changes stay/)).toBeNull();
  });

  it('in Spanish, the offline notice', () => {
    setNavigator('language', 'es-AR');
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => markUnreachable());
    expect(screen.getByText('Sin conexión: los cambios quedan en este equipo hasta que vuelva la conexión.')).toBeTruthy();
    act(() => markReachable());
  });
});

describe('shell: a new version of the app', () => {
  const NOTICE = 'A new version of Tiza is ready.';

  it('without a waiting version there is no notice; with one, the notice offers Reload and does not reload by itself', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    expect(screen.queryByText(NOTICE)).toBeNull();
    // The registration is done when the page finishes loading, without competing with it.
    expect(h.swOptions?.immediate).toBe(false);
    act(() => h.swWaiting?.(true));
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(h.swUpdates).toEqual([]);
  });

  it('Reload asks to activate the new version (with a reload of the page)', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(h.swUpdates).toEqual([true]);
  });

  it('Dismiss hides the notice and activates nothing', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(h.swUpdates).toEqual([]);
  });

  it('in Spanish', () => {
    setNavigator('language', 'es-AR');
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    expect(screen.getByText('Hay una versión nueva de Tiza.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(h.swUpdates).toEqual([true]);
  });

  it('if the registration fails, it only goes to the console', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => h.swOptions?.onRegisterError?.(new Error('registro')));
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    consoleError.mockRestore();
  });

  it('several tabs: onNeedReload reloads only the tab where Reload was pressed', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    // The plugin calls onNeedReload when the new version takes control, without anyone asking for it in this tab.
    expect(h.swOptions?.onNeedReload).toBeTypeOf('function');
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(h.swUpdates).toEqual([true]);
    expect(reload).not.toHaveBeenCalled();
    act(() => h.swOptions?.onNeedReload?.());
    expect(reload).toHaveBeenCalledTimes(1);
    reload.mockRestore();
  });

  it('several tabs: without having pressed Reload here, it does not reload and the notice comes back even if it was dismissed', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swWaiting?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    // Another tab activated the new version.
    act(() => h.swOptions?.onNeedReload?.());
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(NOTICE)).toBeTruthy();
    // Dismissing it holds until another tab changes something again.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    // And if the notice reappears, Reload reloads without asking the service worker for anything (there is no waiting
    // one any more).
    act(() => h.swOptions?.onNeedReload?.());
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(h.swUpdates).toEqual([]);
    reload.mockRestore();
  });

  it('several tabs: a tab that never saw the waiting version also shows the notice', () => {
    h.firstUser = { uid: 'u1', isAnonymous: false, displayName: null };
    start('/');
    act(() => h.swOptions?.onNeedReload?.());
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('an old tab that opens a page whose code is no longer there: the other-tab notice instead of the page, and the shell stays', async () => {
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
    // The shell, the ticket title and the tabs are still mounted.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Fractions');
    expect(tabs()).toHaveLength(7);
    expect(screen.getByText('Settings')).toBeTruthy();
    // Nothing reloads by itself; Reload does it by hand.
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
    // Another ticket tab loads: the failure of one page does not carry over to the next.
    h.resultsChunkFails = false;
    fireEvent.click(tabs()[4]);
    expect(await screen.findByText('Nothing left to review.')).toBeTruthy();
    expect(screen.queryByText(/updated in another tab/)).toBeNull();
    consoleError.mockRestore();
    reload.mockRestore();
  });

});
