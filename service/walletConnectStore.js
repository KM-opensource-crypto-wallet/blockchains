import {safeJsonStringify} from '@walletconnect/safe-json';
import {captureError} from 'services/logger';

/*
 * Where WalletConnect keeps its pairings, sessions and their keys. By default
 * the library writes them unencrypted (AsyncStorage / its own IndexedDB
 * database); each app gives an encrypted `store` instead, through the alias
 * security/walletConnectStorage. This file holds what both apps share: the
 * library's storage interface and the one-time move of the old entries, so
 * users stay connected.
 *
 * store  = {get, set, setDurable, remove, keys}: strings, all async.
 *          `set` may hold a write back while the app is locked; `setDurable`
 *          either is on disk when it resolves or throws.
 * legacy = {get, remove, keys}: the library's old place, strings.
 * normalizeKey: how the old place wrote the library's keys.
 */
export const WALLET_CONNECT_PREFIX = 'walletConnect:';
// MOVED: everything is copied, the old entries may still be there.
// DONE: the old entries are gone too.
const STATE_KEY = 'walletConnectStore.state';
const MOVED = 'moved';
const DONE = 'done';

const isLegacyKey = key =>
  typeof key === 'string' &&
  (key.startsWith('wc@2') || key.startsWith('WALLETCONNECT_'));

const asText = value =>
  typeof value === 'string' ? value : safeJsonStringify(value);

// Plain JSON, plus the "123n" safeJsonStringify writes for a BigInt. Not the
// reader that comes with it: that one can change long numbers inside texts, so
// an entry would not read back as it was written.
const fromText = text => {
  try {
    return JSON.parse(text, (_key, value) =>
      typeof value === 'string' && /^\d+n$/.test(value)
        ? BigInt(value.slice(0, -1))
        : value,
    );
  } catch (e) {
    return text;
  }
};

const report = (error, op) =>
  captureError(error, {
    level: 'warning',
    tags: {area: 'walletconnect', op},
  });

const copyLegacyEntries = async ({store, legacy, normalizeKey}) => {
  // Left by an earlier try that failed; the library kept using the old place
  // since, so they can be out of date.
  for (const key of await store.keys()) {
    if (key.startsWith(WALLET_CONNECT_PREFIX)) {
      await store.remove(key);
    }
  }
  for (const key of (await legacy.keys()).filter(isLegacyKey)) {
    const value = await legacy.get(key);
    if (value === null || value === undefined) {
      continue;
    }
    const text = asText(value);
    const target = WALLET_CONNECT_PREFIX + normalizeKey(key);
    await store.setDurable(target, text);
    if ((await store.get(target)) !== text) {
      throw new Error('A copied WalletConnect entry does not read back');
    }
  }
};

const removeLegacyEntries = async legacy => {
  for (const key of (await legacy.keys()).filter(isLegacyKey)) {
    await legacy.remove(key);
  }
};

/**
 * @returns the storage for WalletConnect's Core, or undefined when the old
 * entries could not be copied: the library then keeps using its old place, and
 * the move is tried again at the next start. Once moved, a store that cannot
 * be read throws: an empty one would make every session look disconnected.
 */
export const openWalletConnectStore = async ({
  store,
  legacy,
  normalizeKey = key => key,
}) => {
  let state = await store.get(STATE_KEY);
  if (state !== MOVED && state !== DONE) {
    try {
      await copyLegacyEntries({store, legacy, normalizeKey});
      await store.setDurable(STATE_KEY, MOVED);
      state = MOVED;
    } catch (error) {
      report(error, 'move_storage');
      return undefined;
    }
  }
  if (state === MOVED) {
    try {
      await removeLegacyEntries(legacy);
      await store.setDurable(STATE_KEY, DONE);
    } catch (error) {
      report(error, 'remove_old_storage');
    }
  }

  const nameOf = key => WALLET_CONNECT_PREFIX + normalizeKey(key);
  const getItem = async key => {
    const text = await store.get(nameOf(key));
    return text === null || text === undefined ? undefined : fromText(text);
  };
  const getKeys = async () =>
    (await store.keys())
      .filter(key => key.startsWith(WALLET_CONNECT_PREFIX))
      .map(key => key.slice(WALLET_CONNECT_PREFIX.length));
  return {
    getKeys,
    getEntries: async () =>
      Promise.all(
        (await getKeys()).map(async key => [key, await getItem(key)]),
      ),
    getItem,
    setItem: (key, value) => store.set(nameOf(key), asText(value)),
    removeItem: key => store.remove(nameOf(key)),
  };
};
