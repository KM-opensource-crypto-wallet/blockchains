/**
 *   npx jest dok-wallet-blockchain-networks/service/walletConnectStore.test.js
 */
jest.mock('services/logger', () => ({captureError: jest.fn()}));

import {captureError} from 'services/logger';
import {openWalletConnectStore} from './walletConnectStore';

const SESSION_KEY = 'wc@2:client:0.3//session';
const KEYCHAIN_KEY = 'wc@2:core:0.3//keychain';

const kv = (entries = {}) => {
  const map = new Map(Object.entries(entries));
  const set = jest.fn(async (key, value) => {
    map.set(key, value);
  });
  return {
    map,
    get: jest.fn(async key => (map.has(key) ? map.get(key) : null)),
    set,
    setDurable: set,
    remove: jest.fn(async key => {
      map.delete(key);
    }),
    keys: jest.fn(async () => [...map.keys()]),
  };
};
const oldEntries = () => ({
  [SESSION_KEY]: JSON.stringify([{topic: 't1'}]),
  [KEYCHAIN_KEY]: JSON.stringify({t1: 'key'}),
  theme: 'dark',
});

beforeEach(() => jest.clearAllMocks());

describe('openWalletConnectStore', () => {
  it('moves the old entries once and leaves everything else', async () => {
    const store = kv();
    const legacy = kv(oldEntries());
    const storage = await openWalletConnectStore({store, legacy});

    expect(await storage.getItem(SESSION_KEY)).toEqual([{topic: 't1'}]);
    expect(await storage.getItem(KEYCHAIN_KEY)).toEqual({t1: 'key'});
    expect([...legacy.map.keys()]).toEqual(['theme']);
    expect((await storage.getKeys()).sort()).toEqual(
      [SESSION_KEY, KEYCHAIN_KEY].sort(),
    );

    await openWalletConnectStore({store, legacy});
    expect(legacy.keys).toHaveBeenCalledTimes(2);
  });

  it('keeps the old place when a copy fails, and tries again', async () => {
    const store = kv();
    const legacy = kv(oldEntries());
    store.setDurable = jest.fn(async () => {
      throw new Error('locked');
    });
    expect(await openWalletConnectStore({store, legacy})).toBeUndefined();
    expect(legacy.map.size).toBe(3);
    expect(captureError).toHaveBeenCalledTimes(1);

    store.setDurable = store.set;
    const storage = await openWalletConnectStore({store, legacy});
    expect(await storage.getItem(SESSION_KEY)).toEqual([{topic: 't1'}]);
  });

  it('a second try does not keep what the failed one copied', async () => {
    const store = kv();
    const legacy = kv({...oldEntries(), 'wc@2:gone': '"old"'});
    const save = store.setDurable;
    store.setDurable = jest.fn(async (key, value) => {
      if (key.endsWith('state')) {
        throw new Error('full');
      }
      await save(key, value);
    });
    expect(await openWalletConnectStore({store, legacy})).toBeUndefined();
    // The library goes on with its old place and drops an entry there.
    legacy.map.delete('wc@2:gone');

    store.setDurable = save;
    const storage = await openWalletConnectStore({store, legacy});
    expect(await storage.getItem('wc@2:gone')).toBeUndefined();
    expect(await storage.getItem(SESSION_KEY)).toEqual([{topic: 't1'}]);
  });

  it('keeps the old place when a copy does not read back', async () => {
    const store = kv();
    store.get = jest.fn(async () => null);
    const legacy = kv(oldEntries());
    expect(await openWalletConnectStore({store, legacy})).toBeUndefined();
    expect(legacy.remove).not.toHaveBeenCalled();
  });

  it('never copies old entries over newer ones after the move', async () => {
    const store = kv();
    const legacy = kv(oldEntries());
    legacy.remove = jest.fn(async () => {
      throw new Error('busy');
    });
    const storage = await openWalletConnectStore({store, legacy});
    await storage.setItem(SESSION_KEY, [{topic: 'new'}]);

    const again = await openWalletConnectStore({store, legacy});
    expect(await again.getItem(SESSION_KEY)).toEqual([{topic: 'new'}]);
  });

  it('throws when the store cannot be read, instead of looking empty', async () => {
    const store = kv();
    store.get = jest.fn(async () => {
      throw new Error('unavailable');
    });
    await expect(openWalletConnectStore({store, legacy: kv()})).rejects.toThrow(
      'unavailable',
    );
  });

  it('finds entries the old place wrote under a changed key', async () => {
    const normalizeKey = key => key.replace(/[/]/g, ':').replace(/:+/g, ':');
    const legacy = kv({'wc@2:client:0.3:session': '[{"topic":"t1"}]'});
    const storage = await openWalletConnectStore({
      store: kv(),
      legacy,
      normalizeKey,
    });
    expect(await storage.getItem(SESSION_KEY)).toEqual([{topic: 't1'}]);
  });

  it('answers undefined for a missing entry and keeps text and big numbers', async () => {
    const storage = await openWalletConnectStore({store: kv(), legacy: kv()});
    expect(await storage.getItem('wc@2:none')).toBeUndefined();
    await storage.setItem('wc@2:a', 'plain text');
    await storage.setItem('wc@2:b', {id: 12345678901234567890n});
    expect(await storage.getItem('wc@2:a')).toBe('plain text');
    expect(await storage.getItem('wc@2:b')).toEqual({
      id: 12345678901234567890n,
    });
    expect(await storage.getEntries()).toHaveLength(2);
    await storage.removeItem('wc@2:a');
    expect(await storage.getKeys()).toEqual(['wc@2:b']);
  });

  it('reads back an entry whose text holds a very large number', async () => {
    const history = [
      {id: 1, params: ['0xabc', '{"value":1000000000000000000}']},
      {id: 2, params: ['0xabc', '[9007199254740993]']},
    ];
    const legacy = kv({[SESSION_KEY]: JSON.stringify(history)});
    const storage = await openWalletConnectStore({store: kv(), legacy});
    expect(await storage.getItem(SESSION_KEY)).toEqual(history);
    await storage.setItem('wc@2:core:0.3//history', history);
    expect(await storage.getItem('wc@2:core:0.3//history')).toEqual(history);
  });
});
