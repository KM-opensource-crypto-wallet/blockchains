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
  createWalletsBatch,
  deleteWallet,
  recoverVaultOnlyWallets,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {hasVisibleWallet} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {settingsSlice} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {fetchCurrenciesAPI} from 'dok-wallet-blockchain-networks/service/dokApi';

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

it('a list with hidden wallets only counts as no wallet', () => {
  const hidden = wallet('H', {hideSettings: {...CODE, isHidden: true}});
  const shown = wallet('S', {hideSettings: {...CODE, isHidden: false}});
  expect(hasVisibleWallet(makeStore([hidden]).getState())).toBe(false);
  expect(hasVisibleWallet(makeStore([]).getState())).toBe(false);
  expect(hasVisibleWallet(makeStore([hidden, shown]).getState())).toBe(true);
  expect(hasVisibleWallet(makeStore([wallet('A')]).getState())).toBe(true);
});
