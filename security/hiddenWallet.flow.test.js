/**
 * Hidden wallets end to end, with the real vault and vault sync: once
 * hidden, a wallet's keys are neither in memory nor in the vault's plain
 * entry, only its code opens them, and hiding it again needs no code.
 *
 *   npx jest dok-wallet-blockchain-networks/security/hiddenWallet.flow.test.js
 */
import {configureStore, createSlice} from '@reduxjs/toolkit';
import * as vault from 'dok-wallet-blockchain-networks/security/vault';
import {createVaultSync} from 'dok-wallet-blockchain-networks/security/vaultSync';
import {
  extractVaultPayload,
  stripWalletSecrets,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';
import * as secureStore from 'security/secureStore';
import {
  isWalletKeyOpen,
  loadSealedWallets,
  openWallet,
  prepareHiddenWalletsForUnlock,
  resetHiddenWalletVault,
  sealWallet,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import {VAULT_ERROR_CODES} from 'dok-wallet-blockchain-networks/security/errors';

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
  // `setDelayMs`: how long each write takes.
  const state = {
    failSetKey: null,
    failSets: 0,
    failGetKey: null,
    failGets: 0,
    setDelayMs: 0,
  };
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
      state.setDelayMs = 0;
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
      if (state.setDelayMs) {
        await new Promise(resolve => setTimeout(resolve, state.setDelayMs));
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

// The parts of walletsSlice these flows use, with the same action types.
const wallets = createSlice({
  name: 'wallets',
  initialState: {allWallets: []},
  reducers: {
    setWallets: (state, {payload}) => {
      state.allWallets = payload;
    },
    setWalletHideSettings: (state, {payload}) => {
      const wallet = state.allWallets.find(
        w => w.clientId === payload.clientId,
      );
      wallet.hideSettings = {
        isHidden: true,
        secretCodeHash: 'h',
        secretCodeSalt: 's',
        relockOption: 'BACKGROUND',
      };
    },
    setWalletRevealed: (state, {payload}) => {
      const wallet = state.allWallets.find(
        w => w.clientId === payload.clientId,
      );
      wallet.hideSettings.isHidden = !!payload.isHidden;
    },
    clearWalletKeys: (state, {payload}) => {
      state.allWallets = state.allWallets.map(wallet =>
        payload.clientIds.includes(wallet.clientId)
          ? {...stripWalletSecrets(wallet), hideSettings: wallet.hideSettings}
          : wallet,
      );
    },
    clearLastCoinScanData: (state, {payload}) => {
      state.allWallets.find(
        w => w.clientId === payload.clientId,
      ).lastCoinsScanTimestamp = null;
    },
    deleteWallet: (state, {payload}) => {
      state.allWallets = state.allWallets.filter(w => w.clientId !== payload);
    },
    setCoinKey: (state, {payload}) => {
      const wallet = state.allWallets.find(
        w => w.clientId === payload.clientId,
      );
      wallet.coins = [payload.coin];
    },
  },
});

const HEX = i => `0x${String(i).padStart(2, '0').repeat(32)}`;
const PHRASE = 'abandon '.repeat(11) + 'about';
const shown = {clientId: 'a', walletName: 'Main', phrase: PHRASE, coins: []};
const secret = {
  clientId: 'b',
  walletName: 'Savings',
  privateKey: HEX(7),
  coins: [
    {chain_name: 'ethereum', symbol: 'ETH', address: '0xb', privateKey: HEX(7)},
  ],
};

const flushAll = async sync => {
  for (let i = 0; i < 5; i++) {
    await sync.flush();
    // Sealing runs beside the queue, on another thread.
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

describe('hidden wallet keys', () => {
  let store;
  let sync;
  let onError;

  beforeEach(async () => {
    secureStore.__reset();
    vault.__resetForTests();
    resetHiddenWalletVault();
    onError = jest.fn();
    sync = createVaultSync({debounceMs: 0, onError});
    store = configureStore({
      reducer: {wallets: wallets.reducer},
      middleware: gdm =>
        gdm({serializableCheck: false}).prepend(sync.middleware),
    });
    await vault.createVault('pw');
    store.dispatch(wallets.actions.setWallets([shown, secret]));
    await flushAll(sync);
  });

  const hide = async () => {
    const wallet = store.getState().wallets.allWallets[1];
    await sealWallet('b', extractVaultPayload([wallet]).wallets.b, '4321');
    store.dispatch(wallets.actions.setWalletHideSettings({clientId: 'b'}));
    await flushAll(sync);
  };

  it('takes the keys out of memory and out of the plain vault entry', async () => {
    await hide();
    const inMemory = store.getState().wallets.allWallets[1];
    expect(inMemory.privateKey).toBeUndefined();
    expect(inMemory.coins[0].privateKey).toBeUndefined();
    expect(inMemory.hideSettings.isHidden).toBe(true);
    expect(isWalletKeyOpen('b')).toBe(false);

    const stored = await vault.readSecrets();
    expect(JSON.stringify(stored.wallets)).not.toContain(HEX(7));
    expect(stored.sealed.b).toBeDefined();
    expect(stored.wallets.a.phrase).toBe(PHRASE);
    expect(onError).not.toHaveBeenCalled();
  });

  const seeCleared = () => {
    const seen = [];
    const {clearWalletKeys} = wallets.actions;
    const reducer = wallets.reducer;
    store.replaceReducer((state, action) => {
      if (clearWalletKeys.match(action)) {
        seen.push(action.payload);
      }
      return {wallets: reducer(state?.wallets, action)};
    });
    return seen;
  };

  it('names the addresses whose keys go, for copies that do not name a wallet', async () => {
    const seen = seeCleared();
    await hide();
    expect(seen).toEqual([{clientIds: ['b'], addresses: ['0xb']}]);
  });

  it('an address another open wallet has too keeps its key', async () => {
    store.dispatch(
      wallets.actions.setWallets([
        {...shown, coins: [{address: '0xshared'}]},
        {...secret, coins: [...secret.coins, {address: '0xshared'}]},
      ]),
    );
    const seen = seeCleared();
    await hide();
    expect(seen).toEqual([{clientIds: ['b'], addresses: ['0xb']}]);
  });

  // The payment was opened before the user went over to another address.
  it('names all addresses of a coin, not only the chosen one', async () => {
    store.dispatch(
      wallets.actions.setWallets([
        {
          ...shown,
          coins: [
            {
              address: '0xa',
              deriveAddresses: [{address: '0xa'}, {address: '0xa2'}],
            },
          ],
        },
        {
          ...secret,
          coins: [
            {
              ...secret.coins[0],
              deriveAddresses: [
                {address: '0xb'},
                {address: '0xb2'},
                {address: '0xa2'},
              ],
            },
          ],
        },
      ]),
    );
    const seen = seeCleared();
    await hide();
    expect(seen).toEqual([{clientIds: ['b'], addresses: ['0xb', '0xb2']}]);
  });

  describe('with coins of a scan nobody added yet', () => {
    const scanOf = (syncingWalletClientId, isCancelled = false) => {
      const coinSync = {
        syncingWalletClientId,
        isCancelled,
        coinsWithBalance: [{symbol: 'X', privateKey: HEX(8)}],
      };
      store.replaceReducer((state, action) => ({
        wallets: wallets.reducer(state?.wallets, action),
        coinSync,
      }));
      store.dispatch(
        wallets.actions.setWallets(
          [shown, secret].map(wallet => ({
            ...wallet,
            lastCoinsScanTimestamp: 'today',
          })),
        ),
      );
    };
    const scans = () =>
      store
        .getState()
        .wallets.allWallets.map(wallet => wallet.lastCoinsScanTimestamp);

    it('hiding the wallet lets it be scanned again today', async () => {
      scanOf('b');
      await hide();
      expect(scans()).toEqual(['today', null]);
      // The change is saved without the keys.
      const stored = await vault.readSecrets();
      expect(JSON.stringify(stored.wallets)).not.toContain(HEX(7));
      expect(stored.sealed.b).toBeDefined();
    });

    it.each([
      ['the scan of another wallet', 'a', false],
      ['a scan the user stopped', 'b', true],
    ])('%s still counts', async (_, clientId, isCancelled) => {
      scanOf(clientId, isCancelled);
      await hide();
      expect(scans()).toEqual(['today', 'today']);
    });
  });

  it('a deleted wallet is named with its addresses, too', async () => {
    const seen = seeCleared();
    store.dispatch(wallets.actions.deleteWallet('b'));
    await flushAll(sync);
    expect(seen).toEqual([{clientIds: ['b'], addresses: ['0xb']}]);
  });

  it('after a restart, only the code opens the keys', async () => {
    await hide();
    const stored = await vault.readSecrets();
    // A new session: nothing is open; sign-in puts back the visible wallets.
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const {payload: restored, relock} = await prepareHiddenWalletsForUnlock(
      stored,
      store.getState().wallets.allWallets,
    );
    expect(relock).toEqual([]);
    expect(restored.wallets.b.privateKey).toBeUndefined();
    await expect(openWallet('b', '0000')).rejects.toMatchObject({
      code: VAULT_ERROR_CODES.INVALID_PASSWORD,
    });
    const opened = await openWallet('b', '4321');
    expect(opened.privateKey).toBe(HEX(7));
  });

  it('a wallet left revealed across a restart keeps its sealing', async () => {
    await hide();
    const opened = await openWallet('b', '4321');
    store.dispatch(
      wallets.actions.setWallets([
        shown,
        {
          ...secret,
          ...opened,
          coins: secret.coins,
          hideSettings: store.getState().wallets.allWallets[1].hideSettings,
        },
      ]),
    );
    store.dispatch(
      wallets.actions.setWalletRevealed({clientId: 'b', isHidden: false}),
    );
    await flushAll(sync);
    const beforeRestart = await vault.readSecrets();
    expect(beforeRestart.openKeys.b).toBeDefined();

    // Restart: memory empty; sign-in reopens the key from the vault.
    resetHiddenWalletVault();
    loadSealedWallets(beforeRestart);
    const {relock} = await prepareHiddenWalletsForUnlock(
      beforeRestart,
      store.getState().wallets.allWallets,
    );
    expect(relock).toEqual([]);
    expect(isWalletKeyOpen('b')).toBe(true);
    sync.markSynced(beforeRestart);

    // A new key while revealed, then hidden again without the code.
    store.dispatch(
      wallets.actions.setCoinKey({
        clientId: 'b',
        coin: {
          chain_name: 'tron',
          symbol: 'TRX',
          address: 'T1',
          privateKey: HEX(9),
        },
      }),
    );
    await flushAll(sync);
    store.dispatch(
      wallets.actions.setWalletRevealed({clientId: 'b', isHidden: true}),
    );
    await flushAll(sync);

    const stored = await vault.readSecrets();
    expect(stored.openKeys).toBeUndefined();
    expect(JSON.stringify(stored.wallets)).not.toContain(HEX(9));
    expect(
      store.getState().wallets.allWallets[1].coins[0].privateKey,
    ).toBeUndefined();
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const again = await openWallet('b', '4321');
    expect(again.coins.tron_TRX.privateKey).toBe(HEX(9));
    expect(onError).not.toHaveBeenCalled();
  });

  it('hiding again needs no code and keeps the newest keys', async () => {
    await hide();
    // Revealed with the code: its keys come back and its key stays open.
    const opened = await openWallet('b', '4321');
    store.dispatch(
      wallets.actions.setWallets([
        shown,
        {
          ...secret,
          hideSettings: store.getState().wallets.allWallets[1].hideSettings,
        },
      ]),
    );
    store.dispatch(
      wallets.actions.setWalletRevealed({clientId: 'b', isHidden: false}),
    );
    expect(opened.privateKey).toBe(HEX(7));
    // A new coin key while revealed.
    store.dispatch(
      wallets.actions.setCoinKey({
        clientId: 'b',
        coin: {
          chain_name: 'tron',
          symbol: 'TRX',
          address: 'T1',
          privateKey: HEX(9),
        },
      }),
    );
    await flushAll(sync);
    // Hidden again (background, wallet switch): no code needed.
    store.dispatch(
      wallets.actions.setWalletRevealed({clientId: 'b', isHidden: true}),
    );
    await flushAll(sync);

    expect(
      store.getState().wallets.allWallets[1].coins[0].privateKey,
    ).toBeUndefined();
    const stored = await vault.readSecrets();
    expect(JSON.stringify(stored.wallets)).not.toContain(HEX(9));
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const again = await openWallet('b', '4321');
    expect(again.coins.tron_TRX.privateKey).toBe(HEX(9));
    expect(onError).not.toHaveBeenCalled();
  });

  it('a second hiding action while the first one still saves keeps the sealed keys', async () => {
    await hide();
    await openWallet('b', '4321');
    const {hideSettings} = store.getState().wallets.allWallets[1];
    store.dispatch(
      wallets.actions.setWallets([shown, {...secret, hideSettings}]),
    );
    store.dispatch(
      wallets.actions.setWalletRevealed({clientId: 'b', isHidden: false}),
    );
    await flushAll(sync);

    // The user opens another wallet, then taps again as soon as the hidden
    // wallet's keys have left memory, while the vault is still being written.
    secureStore.__state.setDelayMs = 20;
    store.dispatch(
      wallets.actions.setWalletRevealed({clientId: 'b', isHidden: true}),
    );
    while (store.getState().wallets.allWallets[1].privateKey) {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    store.dispatch({type: 'wallets/setCurrentWalletClientId', payload: 'a'});
    await flushAll(sync);
    // Any later change of a key writes the vault again.
    store.dispatch(
      wallets.actions.setCoinKey({
        clientId: 'a',
        coin: {
          chain_name: 'tron',
          symbol: 'TRX',
          address: 'T1',
          privateKey: HEX(9),
        },
      }),
    );
    await flushAll(sync);

    const stored = await vault.readSecrets();
    resetHiddenWalletVault();
    loadSealedWallets(stored);
    const opened = await openWallet('b', '4321');
    expect(opened.privateKey).toBe(HEX(7));
    expect(onError).not.toHaveBeenCalled();
  });
});
