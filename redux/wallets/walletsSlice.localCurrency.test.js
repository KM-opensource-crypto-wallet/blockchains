/**
 * A coin's rate is in the user's currency. After a currency change no coin
 * keeps the old rate: a fiat amount typed with it would send a wrong amount.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.localCurrency.test.js
 */
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(),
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
  reportExchangeTransactionHash: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(async () => []),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {
  refreshAllWalletsCoins,
  refreshCoins,
  refreshCurrentCoin,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {
  setLocalCurrency,
  settingsSlice,
} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getPrice} from 'dok-wallet-blockchain-networks/service/coinMarketCap';

const eth = {
  _id: 'eth',
  chain_name: 'ethereum',
  type: 'coin',
  symbol: 'ETH',
  decimal: 18,
  isInWallet: true,
  address: '0x1',
  currencyRate: 4000,
  totalAmount: '2',
  totalCourse: '8000.00',
  totalBalanceCourse: '8000.00',
  stakingCourse: '0',
};
const makeStore = () =>
  configureStore({
    reducer: {
      wallets: walletsSlice.reducer,
      settings: settingsSlice.reducer,
      currency: (state = {currencies: []}) => state,
      customRpc: (state = {}) => state,
    },
    middleware: gdm => gdm({serializableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets: [
          {
            clientId: 'a',
            walletName: 'A',
            phrase: 'x',
            coins: [eth],
            selectedCoin: 'eth',
          },
          {clientId: 'b', walletName: 'B', phrase: 'y', coins: [eth]},
        ],
        currentWalletClientId: 'a',
      },
    },
  });
const coinOf = (store, index) =>
  store.getState().wallets.allWallets[index].coins[0];

describe('changing the currency', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCoin.mockResolvedValue({
      address: '0x1',
      privateKey: 'pk',
      getBalance: async () => '2000000000000000000',
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it('drops the old rate and fiat values of every wallet, and keeps the balance', () => {
    const store = makeStore();
    store.dispatch(setLocalCurrency('JPY'));
    for (const index of [0, 1]) {
      expect(coinOf(store, index)).toMatchObject({
        currencyRate: 0,
        totalCourse: '0',
        totalBalanceCourse: '0',
        totalAmount: '2',
        address: '0x1',
      });
    }
  });

  it.each([
    ['of a wallet', () => refreshCoins({walletClientId: 'b'}), 1],
    ['of the open coin', () => refreshCurrentCoin(), 0],
  ])(
    'keeps no old rate from a refresh %s that was still running',
    async (_, refresh, index) => {
      const store = makeStore();
      let answerPrice;
      getPrice.mockReturnValueOnce(
        new Promise(resolve => {
          answerPrice = resolve;
        }),
      );
      const running = store.dispatch(refresh());
      store.dispatch(setLocalCurrency('JPY'));
      answerPrice({ETH: 4000});
      await running;
      expect(coinOf(store, index)).toMatchObject({
        currencyRate: 0,
        totalCourse: '0',
        totalAmount: '2.0',
      });
    },
  );

  it('takes the new rate from the next refresh', async () => {
    const store = makeStore();
    store.dispatch(setLocalCurrency('JPY'));
    getPrice.mockResolvedValue({ETH: 600000});
    await store.dispatch(refreshCoins());
    expect(getPrice).toHaveBeenCalledWith('ETH', 'JPY');
    expect(coinOf(store, 0).currencyRate).toBe(600000);
  });

  // A refresh of all wallets that is running ignores a second one, and the
  // wallets it did first have just lost their rates again.
  it.each([
    ['to another one', ['JPY'], 600000],
    ['away and back', ['JPY', 'EUR'], 3500],
  ])(
    'gives every wallet a rate when it changes %s during the refresh',
    async (_, changes, rate) => {
      const store = makeStore();
      const rates = {EUR: 3500, JPY: 600000};
      let changed = false;
      getPrice.mockImplementation(async (__, currency) => {
        const wallets = store.getState().wallets;
        if (!changed && wallets.refreshingWalletClientId === 'b') {
          changed = true;
          changes.forEach(item => store.dispatch(setLocalCurrency(item)));
          store.dispatch(refreshAllWalletsCoins());
        }
        return {ETH: rates[currency]};
      });
      store.dispatch(setLocalCurrency('EUR'));
      await store.dispatch(refreshAllWalletsCoins());
      expect(changed).toBe(true);
      expect(coinOf(store, 0).currencyRate).toBe(rate);
      expect(coinOf(store, 1).currencyRate).toBe(rate);
    },
  );

  it('refreshes every wallet once when nothing changes meanwhile', async () => {
    const store = makeStore();
    getPrice.mockResolvedValue({ETH: 3500});
    await store.dispatch(refreshAllWalletsCoins());
    expect(getPrice).toHaveBeenCalledTimes(2);
  });
});
