// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ClassKeysContext, classKeys, keyOpensRoster, useRoster } from '../src/app/classes/roster';
import type { ClassKeys } from '../src/app/classes/roster';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';

afterEach(cleanup);

const ROSTER = { names: { '1': 'Ava M.', '3': 'Bruno T.' } };

function withKeys(keys: ClassKeys) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <ClassKeysContext value={keys}>{children}</ClassKeysContext>;
  };
}

function renderRoster(keys: ClassKeys, classId: string, envelope: Uint8Array | null) {
  return renderHook((props: { classId: string; envelope: Uint8Array | null }) => useRoster(props.classId, props.envelope), {
    initialProps: { classId, envelope },
    wrapper: withKeys(keys),
  });
}

describe('useRoster', () => {
  it('sin lista: empty, sin leer la clave', () => {
    const { result } = renderRoster(classKeys(memoryKeyStore()), 'c1', null);
    expect(result.current).toEqual({ names: null, state: 'empty' });
  });

  it('una lista sellada sin nombres: empty con la clave; con otra clave, bad_key; sin clave, no_key', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, 'c1', { names: {} });
    const store = memoryKeyStore();
    await store.save('c1', key);
    const withKey = renderRoster(classKeys(store), 'c1', envelope);
    await waitFor(() => expect(withKey.result.current).toEqual({ names: null, state: 'empty' }));
    const other = memoryKeyStore();
    await other.save('c1', generateClassKey());
    const withOtherKey = renderRoster(classKeys(other), 'c1', envelope);
    await waitFor(() => expect(withOtherKey.result.current.state).toBe('bad_key'));
    const withoutKey = renderRoster(classKeys(memoryKeyStore()), 'c1', envelope);
    await waitFor(() => expect(withoutKey.result.current.state).toBe('no_key'));
  });

  it('mientras lee la clave: loading; sin clave en este equipo: no_key', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, 'c1', ROSTER);
    const { result } = renderRoster(classKeys(memoryKeyStore()), 'c1', envelope);
    expect(result.current.state).toBe('loading');
    await waitFor(() => expect(result.current).toEqual({ names: null, state: 'no_key' }));
  });

  it('con la clave: ok, con los nombres por número', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const { result } = renderRoster(classKeys(store), 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current).toEqual({ names: { 1: 'Ava M.', 3: 'Bruno T.' }, state: 'ok' }));
  });

  it('con otra clave: bad_key', async () => {
    const store = memoryKeyStore();
    await store.save('c1', generateClassKey());
    const { result } = renderRoster(classKeys(store), 'c1', await sealRoster(generateClassKey(), 'c1', ROSTER));
    await waitFor(() => expect(result.current).toEqual({ names: null, state: 'bad_key' }));
  });

  it('un sobre sellado para otro curso no abre: bad_key', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const { result } = renderRoster(classKeys(store), 'c1', await sealRoster(key, 'c2', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('bad_key'));
  });

  it('una clave guardada en esta pestaña después de montar: los nombres aparecen sin recargar', async () => {
    const key = generateClassKey();
    const keys = classKeys(memoryKeyStore());
    const { result } = renderRoster(keys, 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('no_key'));
    await act(() => keys.save('c1', key));
    await waitFor(() => expect(result.current.state).toBe('ok'));
    expect(result.current.names).toEqual({ 1: 'Ava M.', 3: 'Bruno T.' });
  });

  it('reemplazar una clave que no abre por la buena: de bad_key a ok', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', generateClassKey());
    const keys = classKeys(store);
    const { result } = renderRoster(keys, 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('bad_key'));
    await act(() => keys.save('c1', key));
    await waitFor(() => expect(result.current.state).toBe('ok'));
  });

  it('otra lectura del mismo sobre (mismos bytes, otro arreglo) no vuelve a loading', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const envelope = await sealRoster(key, 'c1', ROSTER);
    const { result, rerender } = renderRoster(classKeys(store), 'c1', envelope);
    await waitFor(() => expect(result.current.state).toBe('ok'));
    rerender({ classId: 'c1', envelope: envelope.slice() });
    expect(result.current.state).toBe('ok');
  });

  it('un sobre nuevo (la lista editada) se abre otra vez', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const { result, rerender } = renderRoster(classKeys(store), 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('ok'));
    rerender({ classId: 'c1', envelope: await sealRoster(key, 'c1', { names: { '2': 'Cami' } }) });
    await waitFor(() => expect(result.current.names).toEqual({ 2: 'Cami' }));
  });

  it('si el almacén falla al leer: no_key', async () => {
    const failing: ClassKeys = { ...classKeys(memoryKeyStore()), load: () => Promise.reject(new Error('IndexedDB bloqueado')) };
    const consoleError = console.error;
    console.error = () => {};
    try {
      const { result } = renderRoster(failing, 'c1', await sealRoster(generateClassKey(), 'c1', ROSTER));
      await waitFor(() => expect(result.current.state).toBe('no_key'));
    } finally {
      console.error = consoleError;
    }
  });
});

describe('keyOpensRoster', () => {
  it('la clave del sobre: sí; otra: no; solo un documento sin lista (null) acepta cualquiera', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, 'c1', ROSTER);
    expect(await keyOpensRoster('c1', envelope, key)).toBe(true);
    expect(await keyOpensRoster('c1', envelope, generateClassKey())).toBe(false);
    expect(await keyOpensRoster('c2', envelope, key)).toBe(false);
    expect(await keyOpensRoster('c1', null, generateClassKey())).toBe(true);
    const empty = await sealRoster(key, 'c1', { names: {} });
    expect(await keyOpensRoster('c1', empty, key)).toBe(true);
    expect(await keyOpensRoster('c1', empty, generateClassKey())).toBe(false);
  });
});
