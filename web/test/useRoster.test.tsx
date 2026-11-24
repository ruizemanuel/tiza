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
  it('without a roster: empty, without reading the key', () => {
    const { result } = renderRoster(classKeys(memoryKeyStore()), 'c1', null);
    expect(result.current).toEqual({ names: null, state: 'empty' });
  });

  it('a sealed roster without names: empty with the key; with another key, bad_key; without a key, no_key', async () => {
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

  it('while reading the key: loading; without a key on this device: no_key', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, 'c1', ROSTER);
    const { result } = renderRoster(classKeys(memoryKeyStore()), 'c1', envelope);
    expect(result.current.state).toBe('loading');
    await waitFor(() => expect(result.current).toEqual({ names: null, state: 'no_key' }));
  });

  it('with the key: ok, with the names by number', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const { result } = renderRoster(classKeys(store), 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current).toEqual({ names: { 1: 'Ava M.', 3: 'Bruno T.' }, state: 'ok' }));
  });

  it('with another key: bad_key', async () => {
    const store = memoryKeyStore();
    await store.save('c1', generateClassKey());
    const { result } = renderRoster(classKeys(store), 'c1', await sealRoster(generateClassKey(), 'c1', ROSTER));
    await waitFor(() => expect(result.current).toEqual({ names: null, state: 'bad_key' }));
  });

  it('an envelope sealed for another class does not open: bad_key', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const { result } = renderRoster(classKeys(store), 'c1', await sealRoster(key, 'c2', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('bad_key'));
  });

  it('a key saved in this tab after mounting: the names appear without reloading', async () => {
    const key = generateClassKey();
    const keys = classKeys(memoryKeyStore());
    const { result } = renderRoster(keys, 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('no_key'));
    await act(() => keys.save('c1', key));
    await waitFor(() => expect(result.current.state).toBe('ok'));
    expect(result.current.names).toEqual({ 1: 'Ava M.', 3: 'Bruno T.' });
  });

  it('replacing a key that does not open with the right one: from bad_key to ok', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', generateClassKey());
    const keys = classKeys(store);
    const { result } = renderRoster(keys, 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('bad_key'));
    await act(() => keys.save('c1', key));
    await waitFor(() => expect(result.current.state).toBe('ok'));
  });

  it('another read of the same envelope (same bytes, another array) does not go back to loading', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const envelope = await sealRoster(key, 'c1', ROSTER);
    const { result, rerender } = renderRoster(classKeys(store), 'c1', envelope);
    await waitFor(() => expect(result.current.state).toBe('ok'));
    rerender({ classId: 'c1', envelope: envelope.slice() });
    expect(result.current.state).toBe('ok');
  });

  it('a new envelope (the edited roster) opens again', async () => {
    const key = generateClassKey();
    const store = memoryKeyStore();
    await store.save('c1', key);
    const { result, rerender } = renderRoster(classKeys(store), 'c1', await sealRoster(key, 'c1', ROSTER));
    await waitFor(() => expect(result.current.state).toBe('ok'));
    rerender({ classId: 'c1', envelope: await sealRoster(key, 'c1', { names: { '2': 'Cami' } }) });
    await waitFor(() => expect(result.current.names).toEqual({ 2: 'Cami' }));
  });

  it('if the store fails to read: no_key', async () => {
    const failing: ClassKeys = { ...classKeys(memoryKeyStore()), load: () => Promise.reject(new Error('IndexedDB blocked')) };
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
  it('the key of the envelope: yes; another: no; only a document without a roster (null) accepts any', async () => {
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
