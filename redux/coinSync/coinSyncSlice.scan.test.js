/**
 * A scan for coins with a balance. A network that gives no answer is not "no
 * balance": the scan goes on, says how many coins it could not check, and may
 * be started again at once. Coins found and not added do not count either.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/coinSync/coinSyncSlice.scan.test.js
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
  getPrice: jest.fn(async () => ({ETH: 1})),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(async () => []),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {
  cancelSyncWithCooldown,
  coinSyncSlice,
  forgetUnaddedScan,
  syncAllCoins,
} from 'dok-wallet-blockchain-networks/redux/coinSync/coinSyncSlice';
import {selectUncheckedNote} from 'dok-wallet-blockchain-networks/redux/coinSync/coinSyncSelectors';
import {walletsSlice} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {settingsSlice} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {fetchCurrenciesAPI} from 'dok-wallet-blockchain-networks/service/dokApi';

const listed = symbol => ({
  _id: symbol,
  symbol,
  type: 'token',
  chain_name: 'ethereum',
  contractAddress: `0x${symbol}`,
  decimal: 0,
});
// What each network says: a balance, or null for no answer.
let balances;
let store;
const scan = () => store.dispatch(syncAllCoins({walletClientId: 'w1'}));
const state = () => store.getState().coinSync;
const lastScan = () =>
  store.getState().wallets.allWallets[0].lastCoinsScanTimestamp;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  balances = {AAA: '5', BBB: '0', CCC: '0'};
  fetchCurrenciesAPI.mockImplementation(async () => ({
    data: {data: Object.keys(balances).map(listed)},
  }));
  getCoin.mockImplementation(async (phrase, coin) => ({
    address: '0xMe',
    privateKey: 'key',
    getBalance: async () => {
      if (balances[coin.symbol] === null) {
        throw new Error('timeout');
      }
      return balances[coin.symbol];
    },
  }));
  store = configureStore({
    reducer: {
      wallets: walletsSlice.reducer,
      settings: settingsSlice.reducer,
      coinSync: coinSyncSlice.reducer,
      currency: (currency = {currencies: []}) => currency,
      customRpc: (customRpc = {}) => customRpc,
    },
    middleware: gdm => gdm({serializableCheck: false, immutableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.getInitialState(),
        currentWalletClientId: 'w1',
        allWallets: [
          {
            clientId: 'w1',
            walletName: 'Main',
            phrase: 'phrase',
            chain_existing_coin: {
              ethereum: {address: '0xMe', privateKey: 'key'},
            },
            coins: [],
          },
        ],
      },
    },
  });
});
afterEach(() => jest.restoreAllMocks());

it('counts as the scan of the day when all coins were checked', async () => {
  await scan();
  expect(state().coinsWithBalance.map(({symbol}) => symbol)).toEqual(['AAA']);
  expect(state().status).toBe('completed');
  expect(selectUncheckedNote(store.getState())).toBe('');
  expect(lastScan()).toBeTruthy();
});

it('says what it could not check, and can start again at once', async () => {
  balances.BBB = null;
  await scan();
  expect(state().coinsWithBalance.map(({symbol}) => symbol)).toEqual(['AAA']);
  expect(selectUncheckedNote(store.getState())).toMatch(
    /^1 of 3 coins could not be checked/,
  );
  expect(lastScan()).toBeFalsy();

  balances.BBB = '2';
  await scan();
  expect(state().coinsWithBalance.map(({symbol}) => symbol)).toEqual([
    'AAA',
    'BBB',
  ]);
  expect(selectUncheckedNote(store.getState())).toBe('');
  expect(lastScan()).toBeTruthy();
});

it('counts when the user stopped it, whatever was found', async () => {
  balances = {AAA: '5', BBB: null, CCC: '0', DDD: '0'};
  const {addCoinWithBalance, addUncheckedCoin} = coinSyncSlice.actions;
  const running = scan();
  while (!store.getState().coinSync.syncingWalletClientId) {
    await new Promise(resolve => setImmediate(resolve));
  }
  store.dispatch(addCoinWithBalance({symbol: 'AAA'}));
  store.dispatch(addUncheckedCoin());
  store.dispatch(cancelSyncWithCooldown());
  await running;
  expect(state()).toMatchObject({
    status: 'completed',
    coinsWithBalance: [{symbol: 'AAA'}],
  });
  // It cannot start again today, so it must not offer that.
  expect(selectUncheckedNote(store.getState())).toBe('');
  expect(store.dispatch(forgetUnaddedScan())).toBe(false);
  expect(lastScan()).toBeTruthy();
});

it.each([
  ['no answer', async () => undefined],
  ['an empty list', async () => ({data: {data: []}})],
])('fails when the coin list came with %s', async (_, request) => {
  fetchCurrenciesAPI.mockImplementation(request);
  await scan();
  expect(state().status).toBe('error');
  expect(lastScan()).toBeFalsy();
});

it('does not count when the coins it found go without being added', async () => {
  await scan();
  expect(store.dispatch(forgetUnaddedScan())).toBe(true);
  expect(lastScan()).toBeFalsy();
});
