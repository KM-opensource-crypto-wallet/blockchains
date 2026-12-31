import {configureStore, createSlice} from '@reduxjs/toolkit';
import * as vault from 'dok-wallet-blockchain-networks/security/vault';
import {
  IMMEDIATE_VAULT_WRITE_ACTIONS,
  createVaultSync,
} from 'dok-wallet-blockchain-networks/security/vaultSync';
import {extractVaultPayload} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';
import {
  applyHiddenWalletsToPayload,
  closeWallet,
  forgetWallet,
  loadSealedWallets,
  openWallet,
  resetHiddenWalletVault,
  sealWallet,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import * as secureStore from 'security/secureStore';
import {closeWalletToasts, showToast} from 'utils/toast';

jest.mock('utils/toast', () => ({
  closeWalletToasts: jest.fn(),
  showToast: jest.fn(),
}));

jest.mock('services/logger', () => ({
  addBreadcrumb: jest.fn(),
  captureError: jest.fn(),
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('security/secureStore', () => {
  const items = new Map();
  const writes = [];
  // `failSets`: how many upcoming writes of `failSetKey` should throw;
  // `failGets` likewise for reads of `failGetKey`.
  const state = {failSetKey: null, failSets: 0, failGetKey: null, failGets: 0};
  return {
    capabilities: {biometric: false},
    __items: items,
    __writes: writes,
    __state: state,
    __reset: () => {
      items.clear();
      writes.length = 0;
      state.failSetKey = null;
      state.failSets = 0;
      state.failGetKey = null;
      state.failGets = 0;
    },
    get: async key => {
      if (state.failGets > 0 && key === state.failGetKey) {
        state.failGets -= 1;
        throw new Error('secure store read failed');
      }
      return items.has(key) ? items.get(key) : null;
    },
    set: async (key, value) => {
      if (state.failSets > 0 && key === state.failSetKey) {
        state.failSets -= 1;
        throw new Error('secure store write failed');
      }
      writes.push(key);
      items.set(key, value);
    },
    remove: async key => {
      items.delete(key);
    },
    has: async key => items.has(key),
  };
});

jest.mock('dok-wallet-blockchain-networks/security/vaultCore', () => {
  const actual = jest.requireActual(
    'dok-wallet-blockchain-networks/security/vaultCore',
  );
  return {
    ...actual,
    wrapDek: (dek, password, options = {}) =>
      actual.wrapDek(dek, password, {iterations: 1000, ...options}),
  };
});

// A stand-in for walletsSlice with the same action-type prefix. The listener
// only looks at `action.type` and `state.wallets.allWallets`.
const walletsStub = createSlice({
  name: 'wallets',
  initialState: {allWallets: [], balance: 0},
  reducers: {
    resetWallet: () => ({allWallets: [], balance: 0}),
    setWallets: (state, {payload}) => {
      state.allWallets = payload;
    },
    deleteWallet: (state, {payload}) => {
      state.allWallets = state.allWallets.filter(w => w.clientId !== payload);
    },
    clearWalletHideSettings: (state, {payload}) => {
      delete state.allWallets.find(w => w.clientId === payload.clientId)
        .hideSettings;
    },
    touchBalance: state => {
      // Changes allWallets reference without changing any secret.
      state.allWallets = state.allWallets.map(w => ({...w}));
      state.balance += 1;
    },
    clearKeys: state => {
      state.areKeysCleared = true;
    },
    unrelated: state => {
      state.balance += 1;
    },
  },
});
const createWalletFulfilled = payload => ({
  type: 'wallets/createWallet/fulfilled',
  payload,
});
// Real thunks change allWallets inside their fulfilled reducer; emulate that
// for the one immediate-write action the tests dispatch by hand.
const rootReducer = (state = {}, action) =>
  action.type === 'wallets/createWallet/fulfilled'
    ? {wallets: {...state.wallets, allWallets: action.payload}}
    : {wallets: walletsStub.reducer(state.wallets, action)};

const HEX = i => `0x${String(i).padStart(2, '0').repeat(32)}`;
const walletA = {
  clientId: 'a',
  phrase: 'abandon '.repeat(11) + 'about',
  coins: [],
};
const walletB = {
  clientId: 'b',
  privateKey: HEX(2),
  coins: [
    {chain_name: 'ethereum', symbol: 'ETH', address: '0xb', privateKey: HEX(2)},
  ],
};

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));
// Number of vault.blob writes so far (createVault itself writes one).
const blobWrites = () =>
  secureStore.__writes.filter(key => key === 'vault.blob').length;

describe('vaultSync', () => {
  let store;
  let sync;
  let onError;

  beforeEach(async () => {
    // setImmediate drives flushMicrotasks(); only the debounce timer is faked.
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    secureStore.__reset();
    vault.__resetForTests();
    resetHiddenWalletVault();
    onError = jest.fn();
    showToast.mockClear();
    sync = createVaultSync({debounceMs: 500, onError});
    store = configureStore({
      reducer: rootReducer,
      middleware: gdm =>
        gdm({serializableCheck: false}).prepend(sync.middleware),
      preloadedState: {wallets: {allWallets: [], balance: 0}},
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('writes immediately on wallet-creating actions (no debounce)', async () => {
    await vault.createVault('pw');
    const before = blobWrites();
    store.dispatch(createWalletFulfilled([walletA]));
    // No timer advance: the write must not wait for the debounce window.
    await flushMicrotasks();
    await sync.flush();

    expect(blobWrites()).toBe(before + 1);
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));
    expect(IMMEDIATE_VAULT_WRITE_ACTIONS).toContain(
      'wallets/createWallet/fulfilled',
    );
  });

  // A message that names a wallet which hides itself must not outlast it.
  it('keeps only the messages of wallets that are open', () => {
    const hidden = {
      clientId: 'b',
      hideSettings: {isHidden: true, secretCodeHash: 'h'},
    };
    const shown = {...hidden, hideSettings: {isHidden: false}};
    const keptAfter = (allWallets, areKeysCleared) => {
      store.dispatch(walletsStub.actions.setWallets(allWallets));
      if (areKeysCleared) {
        store.dispatch(walletsStub.actions.clearKeys());
      }
      return closeWalletToasts.mock.lastCall[0].except;
    };
    expect(keptAfter([walletA, shown])).toEqual(['a', 'b']);
    expect(keptAfter([walletA, hidden])).toEqual(['a']);
    expect(keptAfter([walletA])).toEqual(['a']);
    // Web takes the keys out of memory when it locks.
    expect(keptAfter([walletA, shown], true)).toEqual([]);
  });

  it('debounces ordinary wallet changes and skips writes whose payload is unchanged', async () => {
    await vault.createVault('pw');
    const before = blobWrites();
    store.dispatch(walletsStub.actions.setWallets([walletA, walletB]));
    store.dispatch(walletsStub.actions.touchBalance());
    store.dispatch(walletsStub.actions.touchBalance());
    expect(blobWrites()).toBe(before);

    jest.advanceTimersByTime(499);
    await flushMicrotasks();
    expect(blobWrites()).toBe(before);
    jest.advanceTimersByTime(1);
    await flushMicrotasks();
    await sync.flush();
    expect(blobWrites()).toBe(before + 1);
    expect(await vault.readSecrets()).toEqual(
      extractVaultPayload([walletA, walletB]),
    );

    // Balance refreshes change the array reference but not the secrets.
    store.dispatch(walletsStub.actions.touchBalance());
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    await sync.flush();
    expect(blobWrites()).toBe(before + 1);
  });

  it('ignores actions outside wallets/ and wallets/ actions that leave allWallets alone', async () => {
    await vault.createVault('pw');
    const before = blobWrites();
    store.dispatch(walletsStub.actions.unrelated());
    store.dispatch({type: 'auth/logInSuccess'});
    jest.advanceTimersByTime(1000);
    await flushMicrotasks();
    await sync.flush();
    expect(blobWrites()).toBe(before);
  });

  it('reports and drops a non-empty payload while the vault is locked', async () => {
    store.dispatch(walletsStub.actions.setWallets([walletA]));
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    await sync.flush();
    expect(onError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tags: {area: 'vault', op: 'write_while_locked'},
      }),
    );
    expect(secureStore.__items.has('vault.blob')).toBe(false);
  });

  it('tells the user when saving keeps failing, not after one failed try', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(2);
    store.dispatch(createWalletFulfilled([walletA]));
    await waitForSaveErrors(1);
    expect(showToast).not.toHaveBeenCalled();
    await sync.flush();
    expect(saveErrors()).toHaveLength(2);
    expect(showToast).toHaveBeenCalledTimes(1);
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('stays silent while locked for secret-stripped wallets (pre-login housekeeping)', async () => {
    // What the store holds before login: persisted wallets with every secret
    // removed. Startup actions reorder / touch them constantly.
    const stripped = {
      clientId: 'x',
      walletName: 'Main',
      coins: [{chain_name: 'ethereum', symbol: 'ETH', address: '0xa'}],
      hideSettings: {isHidden: true, relockOption: 'RELAUNCH'},
    };
    store.dispatch(walletsStub.actions.setWallets([]));
    store.dispatch(walletsStub.actions.setWallets([stripped]));
    store.dispatch(walletsStub.actions.touchBalance());
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    await sync.flush();
    expect(onError).not.toHaveBeenCalled();
    expect(secureStore.__items.has('vault.blob')).toBe(false);
  });

  it('flush() writes a pending debounced change right away', async () => {
    await vault.createVault('pw');
    store.dispatch(walletsStub.actions.setWallets([walletB]));
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletB]));
  });

  const failNextBlobWrites = n => {
    secureStore.__state.failSetKey = 'vault.blob';
    secureStore.__state.failSets = n;
  };
  const saveErrors = () =>
    onError.mock.calls.filter(([, ctx]) => ctx?.tags?.op === 'save_secrets');
  // The write runs through the platform crypto adapter: node crypto settles
  // within microtasks, WebCrypto on real macrotasks (threadpool). Wait for the
  // reported failure instead of assuming one tick.
  const waitForSaveErrors = async n => {
    for (let i = 0; i < 1000 && saveErrors().length < n; i++) {
      await flushMicrotasks();
    }
  };

  it('a failed vault write stays dirty and is retried by the timer', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(1);
    store.dispatch(createWalletFulfilled([walletA]));
    await waitForSaveErrors(1);

    expect(saveErrors()).toHaveLength(1);
    expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});

    jest.advanceTimersByTime(500); // first retry after one debounce window
    await flushMicrotasks();
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));
    expect(saveErrors()).toHaveLength(1);
  });

  it('flush() retries a failed write instead of dropping it, and never rejects', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(1);
    store.dispatch(createWalletFulfilled([walletA]));
    await waitForSaveErrors(1);
    expect(saveErrors()).toHaveLength(1);

    // e.g. app goes to background before the retry timer fires. Resolves
    // true: nothing is left dirty.
    await expect(sync.flush()).resolves.toBe(true);
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));

    // Once written, nothing is left dirty: no further write on the next flush.
    const writesAfter = blobWrites();
    jest.advanceTimersByTime(60000);
    await flushMicrotasks();
    await sync.flush();
    expect(blobWrites()).toBe(writesAfter);
  });

  it('flush() resolves false while a failed write is still dirty (the orphan migration must not commit over it)', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(2);
    store.dispatch(createWalletFulfilled([walletA]));
    await waitForSaveErrors(1);

    // The flush retry fails too: still dirty, nothing in the vault.
    await expect(sync.flush()).resolves.toBe(false);
    expect(saveErrors()).toHaveLength(2);
    expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});

    // The next flush lands it.
    await expect(sync.flush()).resolves.toBe(true);
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));
  });

  it('retries back off and a newer change supersedes the failed snapshot', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(2);
    store.dispatch(createWalletFulfilled([walletA]));
    await waitForSaveErrors(1);
    expect(saveErrors()).toHaveLength(1);

    jest.advanceTimersByTime(500); // retry #1 fails → next retry in 1000ms
    await waitForSaveErrors(2);
    expect(saveErrors()).toHaveLength(2);
    expect(saveErrors()[1][1].extra.retryInMs).toBe(1000);

    // A newer change arrives during the backoff: it carries walletA too, so
    // it replaces the dirty snapshot and goes out on the normal debounce.
    store.dispatch(walletsStub.actions.setWallets([walletA, walletB]));
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(
      extractVaultPayload([walletA, walletB]),
    );
    expect(saveErrors()).toHaveLength(2);

    // Nothing stale fires later.
    const writesAfter = blobWrites();
    jest.advanceTimersByTime(60000);
    await flushMicrotasks();
    expect(blobWrites()).toBe(writesAfter);
  });

  it('markSynced() suppresses the redundant write after unlock+hydrate', async () => {
    await vault.createVault('pw');
    const before = blobWrites();
    const payload = extractVaultPayload([walletA]);
    sync.markSynced(payload);
    store.dispatch(walletsStub.actions.setWallets([walletA]));
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    await sync.flush();
    expect(blobWrites()).toBe(before);
  });

  // Keys may only leave the vault when the user deletes a wallet (or resets).
  // Any other payload that drops a keyed wallet is a defect, never a write.
  describe('key-drop guard', () => {
    it('refuses a write that drops a keyed wallet and reports it', async () => {
      await vault.createVault('pw');
      store.dispatch(walletsStub.actions.setWallets([walletA, walletB]));
      await sync.flush();
      const before = blobWrites();

      store.dispatch(walletsStub.actions.setWallets([walletA]));
      await sync.flush();

      expect(blobWrites()).toBe(before);
      expect(await vault.readSecrets()).toEqual(
        extractVaultPayload([walletA, walletB]),
      );
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Vault write would drop wallet keys',
        }),
        expect.objectContaining({
          tags: expect.objectContaining({op: 'write_refused_key_drop'}),
          extra: expect.objectContaining({dropped: 1, kept: 1}),
        }),
      );
    });

    it('deleteWallet is allowed to drop that wallet, also through a later debounced write', async () => {
      await vault.createVault('pw');
      store.dispatch(walletsStub.actions.setWallets([walletA, walletB]));
      await sync.flush();

      store.dispatch(walletsStub.actions.deleteWallet('b'));
      // A balance refresh lands before the debounce fires; the delete's
      // permission must carry over to the merged snapshot.
      store.dispatch(walletsStub.actions.touchBalance());
      await sync.flush();

      expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));
      expect(onError).not.toHaveBeenCalled();
    });

    // The deletion was wanted, whichever save brings it to the vault.
    describe('when the save of a deletion fails', () => {
      const walletC = {clientId: 'c', phrase: 'c '.repeat(11) + 'c', coins: []};
      const idsInVault = async () =>
        Object.keys((await vault.readSecrets()).wallets).sort();
      const refusals = () =>
        onError.mock.calls.filter(
          ([, context]) => context?.tags?.op === 'write_refused_key_drop',
        );

      beforeEach(async () => {
        await vault.createVault('pw');
        store.dispatch(createWalletFulfilled([walletA, walletB]));
        await sync.flush();
        failNextBlobWrites(1);
        store.dispatch(walletsStub.actions.deleteWallet('b'));
      });

      it('a wallet added before the next try is saved, and the deleted one goes', async () => {
        await waitForSaveErrors(1);
        store.dispatch(createWalletFulfilled([walletA, walletC]));
        expect(await sync.flush()).toBe(true);
        expect(await idsInVault()).toEqual(['a', 'c']);
        expect(refusals()).toEqual([]);
        expect(showToast).not.toHaveBeenCalled();
      });

      it('a change that was already waiting takes it along', async () => {
        store.dispatch(walletsStub.actions.touchBalance());
        await waitForSaveErrors(1);
        jest.advanceTimersByTime(60000);
        await sync.flush();
        store.dispatch(createWalletFulfilled([walletA, walletC]));
        await sync.flush();
        expect(await idsInVault()).toEqual(['a', 'c']);
        expect(refusals()).toEqual([]);
      });

      it('another wallet is still never dropped', async () => {
        await waitForSaveErrors(1);
        store.dispatch(walletsStub.actions.setWallets([walletC]));
        await sync.flush();
        expect(await idsInVault()).toEqual(['a', 'b']);
        expect(refusals()).toHaveLength(1);
      });
    });

    it('a wallet that is back in the list after its deletion is protected again', async () => {
      await vault.createVault('pw');
      store.dispatch(createWalletFulfilled([walletA, walletB]));
      store.dispatch(walletsStub.actions.deleteWallet('b'));
      store.dispatch(createWalletFulfilled([walletA, walletB]));
      await sync.flush();
      store.dispatch(walletsStub.actions.setWallets([walletA]));
      await sync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets)).toEqual([
        'a',
        'b',
      ]);
    });

    it('tells the user once that the keys are not saved, until a save works', async () => {
      await vault.createVault('pw');
      store.dispatch(createWalletFulfilled([walletA, walletB]));
      await sync.flush();
      store.dispatch(walletsStub.actions.setWallets([walletA]));
      await sync.flush();
      store.dispatch(walletsStub.actions.setWallets([]));
      await sync.flush();
      expect(showToast).toHaveBeenCalledTimes(1);
      expect(showToast.mock.calls[0][0]).toMatchObject({
        type: 'errorToast',
        title: 'Wallet keys not saved',
      });

      store.dispatch(
        createWalletFulfilled([walletA, walletB, {...walletA, clientId: 'd'}]),
      );
      await sync.flush();
      store.dispatch(walletsStub.actions.setWallets([walletA]));
      await sync.flush();
      expect(showToast).toHaveBeenCalledTimes(2);
    });

    // The wallet list lost wallet b (its save failed) while the vault kept
    // it. The unlock carries b forward instead of letting the guard refuse
    // every later write.
    it('carried-forward wallets stay in the vault and later writes go through', async () => {
      await vault.createVault('pw');
      const fullPayload = extractVaultPayload([walletA, walletB]);
      await vault.saveSecrets(fullPayload);
      store.dispatch(walletsStub.actions.setWallets([walletA]));
      sync.reset();
      sync.markSynced(fullPayload, {carryForward: {b: fullPayload.wallets.b}});

      const walletC = {clientId: 'c', phrase: 'c '.repeat(11) + 'c', coins: []};
      store.dispatch(createWalletFulfilled([walletA, walletC]));
      await sync.flush();

      expect(onError).not.toHaveBeenCalled();
      expect(Object.keys((await vault.readSecrets()).wallets).sort()).toEqual([
        'a',
        'b',
        'c',
      ]);
    });

    it('once the list has the wallet again, deleting it removes its keys', async () => {
      await vault.createVault('pw');
      const fullPayload = extractVaultPayload([walletA, walletB]);
      await vault.saveSecrets(fullPayload);
      store.dispatch(walletsStub.actions.setWallets([walletA]));
      sync.reset();
      sync.markSynced(fullPayload, {carryForward: {b: fullPayload.wallets.b}});

      // Rebuilt into the list, then deleted by the user.
      store.dispatch(createWalletFulfilled([walletA, walletB]));
      await sync.flush();
      store.dispatch(walletsStub.actions.deleteWallet('b'));
      await sync.flush();

      expect(Object.keys((await vault.readSecrets()).wallets)).toEqual(['a']);
      expect(onError).not.toHaveBeenCalled();
    });

    it('a reset forgets carried-forward wallets', async () => {
      await vault.createVault('pw');
      const fullPayload = extractVaultPayload([walletA, walletB]);
      store.dispatch(walletsStub.actions.setWallets([walletA]));
      sync.markSynced(fullPayload, {carryForward: {b: fullPayload.wallets.b}});
      sync.reset();
      sync.markSynced(extractVaultPayload([walletA]));
      const walletC = {clientId: 'c', phrase: 'c '.repeat(11) + 'c', coins: []};
      store.dispatch(createWalletFulfilled([walletA, walletC]));
      await sync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets)).toEqual([
        'a',
        'c',
      ]);
    });

    it('a lock that strips the secrets is not reported as a key drop', async () => {
      // Web lockSession / rollbackUnlock: markSynced, then clearWalletSecrets
      // (a debounced wallets/ change), then the vault locks before it fires.
      await vault.createVault('pw');
      sync.markSynced(extractVaultPayload([walletA, walletB]));
      store.dispatch(
        walletsStub.actions.setWallets([
          {clientId: 'a', coins: []},
          {clientId: 'b', coins: [{chain_name: 'ethereum', symbol: 'ETH'}]},
        ]),
      );
      vault.lock();
      jest.advanceTimersByTime(500);
      await flushMicrotasks();
      await sync.flush();
      expect(onError).not.toHaveBeenCalled();
    });

    it('checks the vault itself for the first write of a session', async () => {
      await vault.createVault('pw');
      await vault.saveSecrets(extractVaultPayload([walletA, walletB]));
      // No markSynced: lastWritten is unknown, so the stored blob is the reference.
      store.dispatch(walletsStub.actions.setWallets([walletB]));
      await sync.flush();
      expect(await vault.readSecrets()).toEqual(
        extractVaultPayload([walletA, walletB]),
      );
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('a failed baseline read skips the write and keeps it dirty for a guarded retry', async () => {
      await vault.createVault('pw');
      await vault.saveSecrets(extractVaultPayload([walletA, walletB]));
      const before = blobWrites();
      secureStore.__state.failGetKey = 'vault.blob';
      secureStore.__state.failGets = 1;

      store.dispatch(walletsStub.actions.setWallets([walletB]));
      jest.advanceTimersByTime(500);
      for (let i = 0; i < 1000 && onError.mock.calls.length < 1; i++) {
        await flushMicrotasks();
      }
      expect(blobWrites()).toBe(before);
      expect(onError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tags: expect.objectContaining({op: 'read_baseline'}),
        }),
      );

      // The retry reads the baseline again and the key-drop guard still holds.
      await expect(sync.flush()).resolves.toBe(true);
      expect(blobWrites()).toBe(before);
      expect(await vault.readSecrets()).toEqual(
        extractVaultPayload([walletA, walletB]),
      );
      expect(onError).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: 'Vault write would drop wallet keys',
        }),
        expect.anything(),
      );
    });
  });

  // Two tabs of the web wallet share one vault. A tab must never drop the
  // keys of a wallet another tab added after it unlocked.
  describe('keepUnknownWallets (web tabs)', () => {
    const walletC = {clientId: 'c', phrase: 'c '.repeat(11) + 'c', coins: []};
    let tabSync;
    let tab;

    beforeEach(() => {
      tabSync = createVaultSync({
        debounceMs: 500,
        onError,
        keepUnknownWallets: true,
      });
      tab = configureStore({
        reducer: rootReducer,
        middleware: gdm =>
          gdm({serializableCheck: false}).prepend(tabSync.middleware),
        preloadedState: {wallets: {allWallets: [walletA], balance: 0}},
      });
    });

    it('keeps a wallet another tab added, in this write and later ones', async () => {
      await vault.createVault('pw');
      await vault.saveSecrets(extractVaultPayload([walletA]));
      tabSync.markSynced(extractVaultPayload([walletA]));
      // The other tab adds wallet B to the vault.
      await vault.saveSecrets(extractVaultPayload([walletA, walletB]));

      tab.dispatch(createWalletFulfilled([walletA, walletC]));
      await tabSync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets).sort()).toEqual([
        'a',
        'b',
        'c',
      ]);

      tab.dispatch(walletsStub.actions.deleteWallet('c'));
      await tabSync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets).sort()).toEqual([
        'a',
        'b',
      ]);
      expect(onError).not.toHaveBeenCalled();
    });

    it('still lets this tab delete its own wallet', async () => {
      await vault.createVault('pw');
      tab.dispatch(createWalletFulfilled([walletA, walletC]));
      await tabSync.flush();
      tab.dispatch(walletsStub.actions.deleteWallet('c'));
      await tabSync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets)).toEqual(['a']);
    });

    it('keeps a deleted wallet that another tab has restored', async () => {
      await vault.createVault('pw');
      tab.dispatch(createWalletFulfilled([walletA, walletC]));
      await tabSync.flush();
      tab.dispatch(walletsStub.actions.deleteWallet('c'));
      await tabSync.flush();
      await vault.saveSecrets(extractVaultPayload([walletA, walletC]));
      tab.dispatch(createWalletFulfilled([walletA, walletB]));
      await tabSync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets).sort()).toEqual([
        'a',
        'b',
        'c',
      ]);
      expect(onError).not.toHaveBeenCalled();
    });

    it('a wallet without keys here never replaces the keys another tab saved', async () => {
      await vault.createVault('pw');
      await vault.saveSecrets(extractVaultPayload([walletA]));
      // Signed in before the other tab had saved the keys of its new wallet.
      const keyless = {clientId: 'c', coins: []};
      tab.dispatch(walletsStub.actions.setWallets([walletA, keyless]));
      await tabSync.flush();
      await vault.saveSecrets(extractVaultPayload([walletA, walletC]));
      tab.dispatch(createWalletFulfilled([walletA, keyless, walletB]));
      await tabSync.flush();
      expect(await vault.readSecrets()).toEqual(
        extractVaultPayload([walletA, walletC, walletB]),
      );
      expect(onError).not.toHaveBeenCalled();
    });

    it('does not take back a deleted wallet while the deletion is not saved', async () => {
      await vault.createVault('pw');
      tab.dispatch(createWalletFulfilled([walletA, walletC]));
      await tabSync.flush();
      failNextBlobWrites(1);
      tab.dispatch(walletsStub.actions.deleteWallet('c'));
      await waitForSaveErrors(1);
      tab.dispatch(createWalletFulfilled([walletA, walletB]));
      await tabSync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets).sort()).toEqual([
        'a',
        'b',
      ]);
    });

    it('leaves no sealed copy of a wallet sign-in found deleted', async () => {
      const walletX = {clientId: 'x', privateKey: HEX(9), coins: []};
      await vault.createVault('pw');
      await sealWallet('x', extractVaultPayload([walletX]).wallets.x, 'abcde');
      await vault.saveSecrets(
        await applyHiddenWalletsToPayload(extractVaultPayload([walletA])),
      );
      expect((await vault.readSecrets()).sealed).toHaveProperty('x');
      // As sign-in does it.
      forgetWallet('x');
      tabSync.markSynced(extractVaultPayload([walletA]), {deleted: ['x']});
      tab.dispatch(walletsStub.actions.touchBalance());
      await tabSync.flush();
      expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));
    });

    it('drops the wallets sign-in found deleted at the next change', async () => {
      await vault.createVault('pw');
      const full = extractVaultPayload([walletA, walletC]);
      await vault.saveSecrets(full);
      tabSync.markSynced(extractVaultPayload([walletA]), {deleted: ['c']});
      tab.dispatch(walletsStub.actions.touchBalance());
      await tabSync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets)).toEqual(['a']);
      expect(onError).not.toHaveBeenCalled();
    });

    // "Reset Wallet": every key goes, also of wallets this tab does not know
    // and of hidden ones.
    describe('after a reset', () => {
      const walletX = {clientId: 'x', privateKey: HEX(9), coins: []};
      beforeEach(async () => {
        await vault.createVault('pw');
        await sealWallet(
          'x',
          extractVaultPayload([walletX]).wallets.x,
          'abcde',
        );
        const hidden = await applyHiddenWalletsToPayload(
          extractVaultPayload([walletA, walletC]),
        );
        expect(Object.keys(hidden.sealed)).toEqual(['x']);
        await vault.saveSecrets(hidden);
      });

      it('nothing of the old wallets is left, sealed copies included', async () => {
        tabSync.markSynced(extractVaultPayload([walletA]));
        tab.dispatch(walletsStub.actions.resetWallet());
        await flushMicrotasks();
        await tabSync.flush();
        expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});

        tab.dispatch(createWalletFulfilled([walletB]));
        await tabSync.flush();
        expect(await vault.readSecrets()).toEqual(
          extractVaultPayload([walletB]),
        );
      });

      it('nor when the first save fails and a new wallet comes first', async () => {
        failNextBlobWrites(1);
        tab.dispatch(walletsStub.actions.resetWallet());
        await waitForSaveErrors(1);
        tab.dispatch(createWalletFulfilled([walletB]));
        await tabSync.flush();
        expect(await vault.readSecrets()).toEqual(
          extractVaultPayload([walletB]),
        );
        expect(onError).toHaveBeenCalledTimes(1);
      });
    });

    it('keeps the hiding another tab set on a wallet this tab still shows', async () => {
      const walletX = {clientId: 'x', privateKey: HEX(9), coins: []};
      const checkValues = {
        secretCodeHash: 'h',
        secretCodeSalt: 's',
        secretCodeIterations: 1000,
      };
      await vault.createVault('pw');
      resetHiddenWalletVault();
      await vault.saveSecrets(extractVaultPayload([walletA, walletX]));
      tabSync.markSynced(extractVaultPayload([walletA, walletX]));
      // The other tab hides X: its sealed copy and its code's check values,
      // no plain keys. This tab never learns of it (it has no open key).
      await sealWallet('x', extractVaultPayload([walletX]).wallets.x, 'abcde');
      const hidden = await applyHiddenWalletsToPayload({
        ...extractVaultPayload([walletA]),
        wallets: {
          ...extractVaultPayload([walletA]).wallets,
          x: {hideSettings: checkValues},
        },
      });
      resetHiddenWalletVault();
      await vault.saveSecrets(hidden);

      // This tab still shows X with its keys and writes.
      tab.dispatch(createWalletFulfilled([walletA, walletX, walletC]));
      await tabSync.flush();
      const stored = await vault.readSecrets();
      expect(stored.wallets.x).toEqual({hideSettings: checkValues});
      expect(stored.sealed.x).toEqual(hidden.sealed.x);
      expect(Object.keys(stored.wallets).sort()).toEqual(['a', 'c', 'x']);
      expect(onError).not.toHaveBeenCalled();
    });

    describe('a wallet whose code another tab changes', () => {
      const walletX = {clientId: 'x', privateKey: HEX(9), coins: []};
      const checks = name => ({
        secretCodeHash: `hash-${name}`,
        secretCodeSalt: 's',
        secretCodeIterations: 1000,
      });
      // What the other tab leaves in the vault once X is hidden with `code`.
      const hideInOtherTab = async code => {
        await sealWallet('x', extractVaultPayload([walletX]).wallets.x, code);
        closeWallet('x');
        const payload = await applyHiddenWalletsToPayload({
          v: 1,
          wallets: {
            ...extractVaultPayload([walletA]).wallets,
            x: {hideSettings: checks(code)},
          },
        });
        await vault.saveSecrets(payload);
        return payload;
      };
      // This tab's own module state: what it knew before the other tab wrote.
      const inThisTab = known => loadSealedWallets(known);
      const codeOpening = async () => {
        const stored = await vault.readSecrets();
        loadSealedWallets(stored);
        const opened = [];
        for (const code of ['first', 'second']) {
          await openWallet('x', code).then(
            entry => opened.push([code, entry.privateKey]),
            () => {},
          );
        }
        return {checks: stored.wallets.x.hideSettings, opened};
      };

      beforeEach(async () => {
        await vault.createVault('pw');
        resetHiddenWalletVault();
      });

      it('while this tab shows it as not hidden, keeps the new code', async () => {
        const first = await hideInOtherTab('first');
        inThisTab(first);
        tabSync.markSynced(first);
        await hideInOtherTab('second');
        inThisTab(first);

        tab.dispatch(createWalletFulfilled([walletA, walletX, walletC]));
        await tabSync.flush();
        expect(await codeOpening()).toEqual({
          checks: checks('second'),
          opened: [['second', HEX(9)]],
        });
      });

      it('while this tab lists it as hidden with the old code, keeps the new code', async () => {
        const first = await hideInOtherTab('first');
        inThisTab(first);
        tabSync.markSynced(first);
        await hideInOtherTab('second');
        inThisTab(first);

        const listed = {
          clientId: 'x',
          coins: [],
          hideSettings: {isHidden: true, ...checks('first')},
        };
        tab.dispatch(createWalletFulfilled([walletA, listed, walletC]));
        await tabSync.flush();
        expect(await codeOpening()).toEqual({
          checks: checks('second'),
          opened: [['second', HEX(9)]],
        });
      });

      const open = {
        ...walletX,
        hideSettings: {isHidden: false, ...checks('first')},
      };
      const CODE_REMOVED = extractVaultPayload([walletA, walletX]);
      // Both tabs have it open with the first code.
      const openInThisTab = async () => {
        const first = await hideInOtherTab('first');
        inThisTab(first);
        tabSync.markSynced(first);
        await openWallet('x', 'first');
        tab.dispatch(createWalletFulfilled([walletA, open]));
        await tabSync.flush();
        return vault.readSecrets();
      };

      it('while it is open in this tab, keeps the new code', async () => {
        const known = await openInThisTab();
        await hideInOtherTab('second');
        inThisTab(known);
        await openWallet('x', 'first');

        // Now and later: this tab goes on with the first code.
        for (const wallets of [
          [walletA, open, walletC],
          [walletA, open, walletC, walletB],
        ]) {
          tab.dispatch(createWalletFulfilled(wallets));
          await tabSync.flush();
        }
        expect(await codeOpening()).toEqual({
          checks: checks('second'),
          opened: [['second', HEX(9)]],
        });
      });

      it('while it is open in this tab, a code taken away stays away', async () => {
        await openInThisTab();
        await vault.saveSecrets(CODE_REMOVED);
        for (const wallets of [
          [walletA, open, walletC],
          [walletA, open, walletC, walletB],
        ]) {
          tab.dispatch(createWalletFulfilled(wallets));
          await tabSync.flush();
        }
        expect(await vault.readSecrets()).toEqual(
          extractVaultPayload([walletA, walletX, walletC, walletB]),
        );
        expect(onError).not.toHaveBeenCalled();
      });

      it('a code this tab takes away does not come back from the other one', async () => {
        const known = await openInThisTab();
        // The other tab saves again before it hears of it: a new sealed copy.
        await vault.saveSecrets(await applyHiddenWalletsToPayload(known));
        tab.dispatch(
          walletsStub.actions.clearWalletHideSettings({clientId: 'x'}),
        );
        await tabSync.flush();
        expect(await vault.readSecrets()).toEqual(CODE_REMOVED);
      });

      it('a code this tab set and could not save yet is not replaced by the stored one', async () => {
        const first = await hideInOtherTab('first');
        inThisTab(first);
        tabSync.markSynced(first);
        // This tab sets the second code; nobody else wrote the vault since.
        await sealWallet(
          'x',
          extractVaultPayload([walletX]).wallets.x,
          'second',
        );
        closeWallet('x');
        const listed = {
          clientId: 'x',
          coins: [],
          hideSettings: {isHidden: true, ...checks('second')},
        };
        tab.dispatch(createWalletFulfilled([walletA, listed, walletC]));
        await tabSync.flush();
        expect(await codeOpening()).toEqual({
          checks: checks('second'),
          opened: [['second', HEX(9)]],
        });
      });
    });

    it('once this tab removed the hiding, new keys of the wallet are saved', async () => {
      const revealed = {
        clientId: 'x',
        privateKey: HEX(9),
        coins: [],
        hideSettings: {
          isHidden: false,
          secretCodeHash: 'h',
          secretCodeSalt: 's',
        },
      };
      await vault.createVault('pw');
      resetHiddenWalletVault();
      await sealWallet('x', extractVaultPayload([revealed]).wallets.x, 'abcde');
      tab.dispatch(createWalletFulfilled([walletA, revealed]));
      await tabSync.flush();

      tab.dispatch(
        walletsStub.actions.clearWalletHideSettings({clientId: 'x'}),
      );
      const [, unhidden] = tab.getState().wallets.allWallets;
      const withNewKey = {
        ...unhidden,
        coins: [{chain_name: 'tron', symbol: 'TRX', privateKey: HEX(8)}],
      };
      tab.dispatch(createWalletFulfilled([walletA, withNewKey]));
      await tabSync.flush();

      const stored = await vault.readSecrets();
      expect(stored.wallets.x.coins.tron_TRX.privateKey).toBe(HEX(8));
      expect(stored.wallets.x.hideSettings).toBeUndefined();
      expect(stored.sealed).toBeUndefined();
      expect(onError).not.toHaveBeenCalled();
    });

    it('without the option, a stale write drops what it does not know (the old behaviour)', async () => {
      await vault.createVault('pw');
      await vault.saveSecrets(extractVaultPayload([walletA]));
      sync.markSynced(extractVaultPayload([walletA]));
      await vault.saveSecrets(extractVaultPayload([walletA, walletB]));
      store.dispatch(createWalletFulfilled([walletA, walletC]));
      await sync.flush();
      expect(Object.keys((await vault.readSecrets()).wallets).sort()).toEqual([
        'a',
        'c',
      ]);
    });
  });

  it('resetWallet empties the vault but keeps it (account stays)', async () => {
    await vault.createVault('pw');
    store.dispatch(walletsStub.actions.setWallets([walletA]));
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));

    store.dispatch(walletsStub.actions.resetWallet());
    await flushMicrotasks();
    await sync.flush();
    expect(await vault.hasVault()).toBe(true);
    expect(vault.isUnlocked()).toBe(true);
    expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});

    // New wallets created right after are saved again.
    store.dispatch(createWalletFulfilled([walletB]));
    await flushMicrotasks();
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletB]));
  });

  it('a failed reset write is retried until the vault is really emptied', async () => {
    await vault.createVault('pw');
    store.dispatch(walletsStub.actions.setWallets([walletA]));
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));

    failNextBlobWrites(1);
    store.dispatch(walletsStub.actions.resetWallet());
    await waitForSaveErrors(1);
    // Reported, and the old keys are still there for now…
    expect(await vault.readSecrets()).toEqual(extractVaultPayload([walletA]));

    // …until the retry (here via flush, e.g. going to background) lands.
    await sync.flush();
    expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});
    expect(saveErrors()).toHaveLength(1);
  });

  it('a write that fails after resetWallet is never retried over the emptied vault', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(1);
    // The wallet write is in flight (will fail) when the reset comes in, so
    // the empty write is queued behind it. The stale snapshot must not be
    // restored and retried once the failure surfaces: that would put the old
    // wallets' keys back into a vault the user just reset.
    store.dispatch(createWalletFulfilled([walletA]));
    store.dispatch(walletsStub.actions.resetWallet());
    await waitForSaveErrors(1);
    await sync.flush();
    expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});

    jest.advanceTimersByTime(60000);
    await flushMicrotasks();
    await sync.flush();
    expect(await vault.readSecrets()).toEqual({v: 1, wallets: {}});
    expect(saveErrors()).toHaveLength(1);
  });

  it('a write that fails behind a newer immediate write is never retried over it', async () => {
    await vault.createVault('pw');
    failNextBlobWrites(1);
    store.dispatch(createWalletFulfilled([walletA]));
    store.dispatch(createWalletFulfilled([walletA, walletB]));
    await waitForSaveErrors(1);
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(
      extractVaultPayload([walletA, walletB]),
    );

    jest.advanceTimersByTime(60000);
    await flushMicrotasks();
    await sync.flush();
    expect(await vault.readSecrets()).toEqual(
      extractVaultPayload([walletA, walletB]),
    );
    expect(saveErrors()).toHaveLength(1);
  });

  it('resetWallet while locked writes nothing and reports nothing', async () => {
    await vault.createVault('pw');
    vault.lock();
    const before = blobWrites();
    store.dispatch(walletsStub.actions.resetWallet());
    await flushMicrotasks();
    await sync.flush();
    expect(blobWrites()).toBe(before);
    expect(onError).not.toHaveBeenCalled();
  });

  it('logOutSuccess destroys the vault (account removed)', async () => {
    await vault.createVault('pw');
    store.dispatch(walletsStub.actions.setWallets([walletA]));
    await sync.flush();
    expect(secureStore.__items.has('vault.blob')).toBe(true);

    store.dispatch({type: 'auth/logOutSuccess'});
    await flushMicrotasks();
    await sync.flush();
    expect(secureStore.__items.size).toBe(0);
    expect(vault.isUnlocked()).toBe(false);
  });
});
