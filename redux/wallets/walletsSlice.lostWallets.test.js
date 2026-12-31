/**
 * Wallets that are gone from the list: deleted in another tab of the web
 * wallet, or lost by a failed save and found again in the vault.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.lostWallets.test.js
 */
jest.mock('utils/toast', () => ({showToast: jest.fn(() => 'toast')}));
jest.mock('utils/navigation', () => ({
  MainNavigation: {getCurrentRouteName: jest.fn(), navigate: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(hash => hash),
}));
jest.mock('myWallet/wallet.service', () => ({
  addCustomDeriveAddressToWallet: jest.fn(),
  addDeriveAddresses: jest.fn(),
  generateMnemonics: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCoinByChainAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  registerUserAPI: jest.fn(() => Promise.resolve()),
  reportExchangeTransactionHash: jest.fn(() => Promise.resolve()),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(async () => []),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {
  clearWalletSecrets,
  createWallet,
  createWalletsBatch,
  deleteWallet,
  rearrangeCurrentWalletCoins,
  recoverVaultOnlyWallets,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {hasVisibleWallet} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  hiddenRestoreOptions,
  restoreItemOfVaultEntry,
} from 'dok-wallet-blockchain-networks/security/vaultOnlyWallets';
import {settingsSlice} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {
  fetchCoinByChainAPI,
  fetchCurrenciesAPI,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {addCustomDeriveAddressToWallet} from 'myWallet/wallet.service';
import {showToast} from 'utils/toast';

const ETH = {
  _id: 'eth',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  symbol: 'ETH',
  type: 'coin',
  decimal: 18,
  status: true,
  name: 'Ethereum',
};
const CODE = {
  secretCodeHash: 'hash',
  secretCodeSalt: 'salt',
  secretCodeIterations: 1000,
};
const wallet = (id, extra) => ({
  clientId: id,
  walletName: id,
  phrase: `phrase of ${id}`,
  coins: [],
  ...extra,
});
const makeStore = (allWallets, currentWalletClientId = 'A') =>
  configureStore({
    reducer: {
      wallets: walletsSlice.reducer,
      settings: settingsSlice.reducer,
      currency: (state = {allCoins: [], currencies: []}) => state,
      customRpc: (state = {customRpcList: {}}) => state,
    },
    middleware: gdm => gdm({serializableCheck: false, immutableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets,
        currentWalletClientId,
      },
    },
  });
const ids = store =>
  store.getState().wallets.allWallets.map(item => item.clientId);

beforeEach(() => {
  jest.useFakeTimers();
  ['error', 'warn', 'log'].forEach(method =>
    jest.spyOn(console, method).mockImplementation(() => {}),
  );
  fetchCurrenciesAPI.mockResolvedValue({data: {data: [ETH]}});
  getCoin.mockImplementation(async phrase => ({
    address: `address of ${phrase}`,
    privateKey: `key of ${phrase}`,
    wallet: {},
    getBalance: async () => '0',
  }));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('a deleted wallet that is restored no longer counts as deleted', () => {
  const store = makeStore([wallet('A'), wallet('B'), wallet('C')]);
  store.dispatch(deleteWallet('B'));
  store.dispatch(deleteWallet('C'));
  expect(store.getState().wallets.deletedWalletIds).toEqual(['B', 'C']);
  store.dispatch({
    type: createWalletsBatch.fulfilled.type,
    payload: {newWallets: [wallet('B')]},
  });
  expect(ids(store)).toEqual(['A', 'B']);
  expect(store.getState().wallets.deletedWalletIds).toEqual(['C']);
});

describe('a wallet only the vault still has', () => {
  const recover = async (store, entries) =>
    store.dispatch(recoverVaultOnlyWallets({entries})).unwrap();

  it('is listed again', async () => {
    const store = makeStore([wallet('A')]);
    expect(await recover(store, {L: {phrase: 'lost'}})).toEqual({
      rebuilt: 1,
      failed: 0,
    });
    const found = store.getState().wallets.allWallets[1];
    expect(found).toMatchObject({
      clientId: 'L',
      phrase: 'lost',
      walletName: 'Recovered wallet',
    });
    expect(found.hideSettings).toBeUndefined();
  });

  it.each([
    ['its phrase came from the vault', {restoreClientId: 'L'}, false],
    ['it is restored on this device', {isVaultRestore: true}, false],
    ['its phrase was typed in', {}, true],
  ])(
    'counts as backed up only when typed in: %s',
    async (_, how, isBackedup) => {
      const store = makeStore([wallet('A')]);
      await store
        .dispatch(createWallet({phrase: 'lost', walletName: 'New', ...how}))
        .unwrap();
      expect(store.getState().wallets.allWallets[1].isBackedup).toBe(
        isBackedup,
      );
    },
  );

  it('has no phrase to confirm when it was made from a private key', async () => {
    fetchCoinByChainAPI.mockResolvedValue(ETH);
    const store = makeStore([wallet('A')]);
    await store
      .dispatch(
        createWallet({
          privateKey: '0xkey',
          chain_name: 'ethereum',
          walletName: 'New',
          isVaultRestore: true,
        }),
      )
      .unwrap();
    expect(store.getState().wallets.allWallets[1].isBackedup).toBe(true);
  });

  it('comes back hidden when it has a secret code', async () => {
    const store = makeStore([wallet('A')]);
    const seen = [];
    store.subscribe(() => {
      seen.push(
        store
          .getState()
          .wallets.allWallets.some(
            item => item.clientId === 'L' && !item.hideSettings?.isHidden,
          ),
      );
    });
    await recover(store, {L: {phrase: 'lost', hideSettings: CODE}});
    expect(store.getState().wallets.allWallets[1]).toMatchObject({
      clientId: 'L',
      phrase: 'lost',
      hideSettings: {...CODE, isHidden: true, relockOption: 'RELAUNCH'},
    });
    // Not shown for a moment either.
    expect(seen).not.toContain(true);
    expect(store.getState().wallets.currentWalletClientId).toBe('A');
  });
});

// Address and key are worked out again from the phrase and the path.
describe('an address the user added with a path of their own', () => {
  const OWN = "m/44'/60'/7'/0/0";
  const accountOf = (phrase, path) => ({
    address: `${path} of ${phrase}`,
    privateKey: `key ${path} of ${phrase}`,
    derivePath: path,
  });
  const entryOf = (phrase, extra) => ({
    phrase,
    deriveKeys: {
      evm: {
        [`address of ${phrase}`]: `key of ${phrase}`,
        [OWN]: accountOf(phrase, OWN).privateKey,
      },
    },
    ...extra,
  });
  beforeEach(() => {
    showToast.mockClear();
    addCustomDeriveAddressToWallet.mockImplementation(
      async (chain, phrase, path) => ({account: accountOf(phrase, path)}),
    );
  });
  afterEach(() => addCustomDeriveAddressToWallet.mockReset());
  const recover = async (store, entries) =>
    store.dispatch(recoverVaultOnlyWallets({entries})).unwrap();
  const foundCoin = store => store.getState().wallets.allWallets[1].coins[0];

  it('comes back with the wallet, after its first address', async () => {
    const store = makeStore([wallet('A')]);
    await recover(store, {L: entryOf('lost')});
    expect(foundCoin(store)).toMatchObject({
      address: 'address of lost',
      deriveAddresses: [
        {address: 'address of lost', privateKey: 'key of lost'},
        {...accountOf('lost', OWN), isCustom: true},
      ],
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('is named when it gives another key, or no answer', async () => {
    const store = makeStore([wallet('A')]);
    addCustomDeriveAddressToWallet
      .mockResolvedValueOnce({account: accountOf('other', OWN)})
      .mockRejectedValueOnce(new Error('native'));
    const entry = entryOf('lost');
    entry.deriveKeys.evm["m/44'/60'/8'/0/0"] = 'k';
    expect(await recover(store, {L: entry})).toMatchObject({rebuilt: 1});
    expect(foundCoin(store).deriveAddresses ?? []).toEqual([]);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0][0]).toMatchObject({
      type: 'warningToast',
      message: expect.stringMatching(
        /Ethereum m\/44'\/60'.* in Recovered wallet/,
      ),
    });
    expect(showToast.mock.calls[0][0].message).toContain(OWN);
  });

  it('is named with its wallet when several come back', async () => {
    const store = makeStore([wallet('A')]);
    addCustomDeriveAddressToWallet.mockRejectedValue(new Error('native'));
    await recover(store, {L: entryOf('one'), M: entryOf('two')});
    const {message} = showToast.mock.calls[0][0];
    const [, first, second] = store.getState().wallets.allWallets;
    expect(first.walletName).not.toBe(second.walletName);
    expect(message).toContain(`Ethereum ${OWN} in ${first.walletName};`);
    expect(message).toContain(`Ethereum ${OWN} in ${second.walletName})`);
  });

  it('is named when its coin is not in the wallet', async () => {
    const store = makeStore([wallet('A')]);
    await recover(store, {
      L: {phrase: 'lost', deriveKeys: {solana: {"m/44'/501'/3'/0'": 'k'}}},
    });
    expect(showToast.mock.calls[0][0].message).toContain("m/44'/501'/3'/0'");
  });

  it('says nothing about a wallet that comes back hidden', async () => {
    const store = makeStore([wallet('A')]);
    addCustomDeriveAddressToWallet.mockRejectedValue(new Error('native'));
    await recover(store, {L: entryOf('lost', {hideSettings: CODE})});
    expect(store.getState().wallets.allWallets).toHaveLength(2);
    expect(showToast).not.toHaveBeenCalled();
    // Its code shows it (walletsSlice.hiddenWallet.test.js).
    expect(store.getState().wallets.allWallets[1].missingAddresses).toEqual([
      {chain_name: 'ethereum', derivePath: OWN},
    ]);
  });

  it('is kept for later only by a wallet that can hide itself', async () => {
    addCustomDeriveAddressToWallet.mockRejectedValue(new Error('native'));
    const store = makeStore([wallet('A')]);
    // "Restore wallets saved on this device" makes them like this.
    await store
      .dispatch(
        createWallet({
          ...restoreItemOfVaultEntry(entryOf('one')),
          ...hiddenRestoreOptions('H', {hideSettings: CODE}),
          walletName: 'Restored wallet',
          isVaultRestore: true,
        }),
      )
      .unwrap();
    // Opened with its code: it can close before the message was read.
    await store
      .dispatch(
        createWallet({
          ...restoreItemOfVaultEntry(entryOf('three')),
          walletName: 'Restored wallet',
          restoreClientId: 'O',
          hideSettings: CODE,
        }),
      )
      .unwrap();
    await recover(store, {L: entryOf('two')});
    const [, hidden, opened, shown] = store.getState().wallets.allWallets;
    expect(hidden.missingAddresses).toHaveLength(1);
    expect(opened.hideSettings.isHidden).toBe(false);
    expect(opened.missingAddresses).toHaveLength(1);
    expect(shown).not.toHaveProperty('missingAddresses');
  });
});

// Web takes the keys out of memory when it locks, for example after the time
// for inactivity. What was under way then must not put new ones there.
describe('locked in the meantime', () => {
  // The app locks while the address of a coin is worked out.
  const lockDuringWork = store =>
    getCoin.mockImplementation(async phrase => {
      store.dispatch(clearWalletSecrets());
      return {
        address: `address of ${phrase}`,
        privateKey: `key of ${phrase}`,
        wallet: {},
        getBalance: async () => '0',
      };
    });
  const locked = 'The wallet was locked. Sign in and try again.';
  const expectNothingAdded = store => {
    expect(ids(store)).toEqual(['A']);
    expect(JSON.stringify(store.getState().wallets)).not.toContain('secret');
  };

  it('a new wallet is not added', async () => {
    const store = makeStore([wallet('A')]);
    lockDuringWork(store);
    const result = await store.dispatch(
      createWallet({walletName: 'New', phrase: 'secret'}),
    );
    expect(result.payload).toBe(locked);
    expectNothingAdded(store);
  });

  // Web's setup page waits a moment before it makes the wallet.
  it('a new wallet that starts right after the lock is not added', async () => {
    const store = makeStore([wallet('A')]);
    store.dispatch(clearWalletSecrets());
    const result = await store.dispatch(
      createWallet({walletName: 'New', phrase: 'secret'}),
    );
    expect(result.payload).toBe(locked);
    expectNothingAdded(store);
  });

  it('wallets of a backup are not added', async () => {
    const store = makeStore([wallet('A')]);
    lockDuringWork(store);
    await expect(
      store
        .dispatch(
          createWalletsBatch([
            wallet('B', {
              phrase: 'secret',
              fromLegacyBackup: true,
              coins: [ETH],
            }),
          ]),
        )
        .unwrap(),
    ).rejects.toMatchObject({message: locked});
    expectNothingAdded(store);
  });

  it('wallets only the vault has wait for the next sign-in', async () => {
    const store = makeStore([wallet('A')]);
    lockDuringWork(store);
    const result = await store
      .dispatch(
        recoverVaultOnlyWallets({
          entries: {L: {phrase: 'secret one'}, M: {phrase: 'secret two'}},
        }),
      )
      .unwrap();
    expect(result).toEqual({rebuilt: 0, failed: 0});
    expectNothingAdded(store);
  });

  // "Restore wallets saved on this device" rebuilds them before it signs in.
  it('a restore that starts locked still adds its wallets', async () => {
    const store = makeStore([]);
    store.dispatch(clearWalletSecrets());
    await store
      .dispatch(
        createWallet({
          walletName: 'Restored',
          phrase: 'secret',
          isVaultRestore: true,
        }),
      )
      .unwrap();
    expect(store.getState().wallets.allWallets[0].phrase).toBe('secret');
  });
});

it('a list with hidden wallets only counts as no wallet', () => {
  const hidden = wallet('H', {hideSettings: {...CODE, isHidden: true}});
  const shown = wallet('S', {hideSettings: {...CODE, isHidden: false}});
  expect(hasVisibleWallet(makeStore([hidden]).getState())).toBe(false);
  expect(hasVisibleWallet(makeStore([]).getState())).toBe(false);
  expect(hasVisibleWallet(makeStore([hidden, shown]).getState())).toBe(true);
  expect(hasVisibleWallet(makeStore([wallet('A')]).getState())).toBe(true);
});

it('a new order of the coins never drops one or brings old amounts back', () => {
  const coins = ['btc', 'bch', 'eth', 'bnb'].map(_id => ({
    _id,
    totalAmount: '2',
  }));
  const store = makeStore([wallet('A', {coins})]);
  // The list of a search, with the amounts of before the last refresh.
  store.dispatch(
    rearrangeCurrentWalletCoins({
      rearrangeCoins: [
        {_id: 'bnb', totalAmount: '1'},
        {_id: 'btc', totalAmount: '1'},
        {_id: 'gone', totalAmount: '1'},
      ],
    }),
  );
  expect(store.getState().wallets.allWallets[0].coins).toEqual(
    ['bnb', 'btc', 'bch', 'eth'].map(_id => ({_id, totalAmount: '2'})),
  );
});
