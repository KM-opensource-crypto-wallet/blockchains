/**
 * What a refresh may write. After a payment only the wallet that paid gets its
 * coin refreshed, never the wallet that happens to be open, and what changed
 * while a refresh ran is newer than the refresh.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.refresh.test.js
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
  getPrice: jest.fn(),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(async () => []),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {MainNavigation} from 'utils/navigation';
import {
  refreshCoins,
  refreshCurrentCoin,
  sendFunds,
  setCurrentWalletClientId,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {settingsSlice} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getPrice} from 'dok-wallet-blockchain-networks/service/coinMarketCap';

const coin = (_id, chain_name, owner, extra) => ({
  _id,
  chain_name,
  type: 'coin',
  symbol: _id.toUpperCase(),
  decimal: 0,
  isInWallet: true,
  address: `${_id} address of ${owner}`,
  privateKey: `${_id} key of ${owner}`,
  totalAmount: '1',
  transactions: [],
  ...extra,
});
const walletOf = owner => ({
  clientId: owner,
  walletName: owner,
  phrase: `phrase of ${owner}`,
  coins: [coin('eth', 'ethereum', owner), coin('atom', 'cosmos', owner)],
  selectedCoin: 'eth',
});

const makeStore = (wallets = [walletOf('main'), walletOf('savings')]) =>
  configureStore({
    reducer: {
      wallets: walletsSlice.reducer,
      settings: settingsSlice.reducer,
      currency: (state = {currencies: []}) => state,
      customRpc: (state = {}) => state,
      currentTransfer: (state = {transferData: {}}) => state,
    },
    middleware: gdm => gdm({serializableCheck: false, immutableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets: wallets,
        currentWalletClientId: 'main',
      },
    },
  });
const coinsOf = (store, clientId) =>
  store.getState().wallets.allWallets.find(item => item.clientId === clientId)
    .coins;
const coinOf = (store, clientId, _id) =>
  coinsOf(store, clientId).find(item => item._id === _id);
const pairOf = item => [item.address, item.privateKey];

// The coin object given is what decides which address and key are used, as in
// the real getCoin.
let onConfirm;
const send = jest.fn(async () => '0xhash');
const setBalance = balance =>
  getCoin.mockImplementation(async (phrase, item) => ({
    address: item.address,
    privateKey: item.privateKey,
    deriveAddresses: item.deriveAddresses,
    getBalance: async () => balance,
    getTransactions: async () => [{link: 'new row', amount: '1'}],
    getTransaction: async () => ({data: {link: '0xhash', amount: '1'}}),
    send,
    waitForConfirmation: async () => {
      onConfirm?.();
      return {status: 'success'};
    },
  }));
// The refresh after a payment is not awaited by it.
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  onConfirm = null;
  getPrice.mockResolvedValue({ETH: 1, ATOM: 1});
  setBalance('5');
});
afterEach(() => console.error.mockRestore());

describe.each([['TransactionList'], ['TransactionDetails'], ['Home']])(
  'after a payment, with %s open',
  routeName => {
    beforeEach(() =>
      MainNavigation.getCurrentRouteName.mockReturnValue(routeName),
    );
    const pay = async (store, payment) => {
      await store.dispatch(sendFunds({to: '0x1', amount: '1', ...payment}));
      await settle();
    };

    it.each([
      ['a swap, which names the wallet', {isExchange: true}, true],
      ['a sale, which names only the coin', {}, false],
    ])(
      'refreshes the wallet that paid, not the open one: %s',
      async (_, payment, isNamed) => {
        const store = makeStore();
        const [mainEth, savingsEth] = ['main', 'savings'].map(id =>
          pairOf(coinOf(store, id, 'eth')),
        );
        await pay(store, {
          ...payment,
          currentCoin: coinOf(store, 'savings', 'eth'),
          currentWallet: isNamed ? walletOf('savings') : null,
        });
        expect(pairOf(coinOf(store, 'main', 'eth'))).toEqual(mainEth);
        expect(pairOf(coinOf(store, 'savings', 'eth'))).toEqual(savingsEth);
        expect(coinOf(store, 'savings', 'eth').totalAmount).toBe('5');
      },
    );

    it('refreshes the wallet that paid when another one was opened meanwhile', async () => {
      const store = makeStore();
      const savingsEth = pairOf(coinOf(store, 'savings', 'eth'));
      onConfirm = () => store.dispatch(setCurrentWalletClientId('savings'));
      await pay(store, {currentCoin: coinOf(store, 'main', 'eth')});
      expect(pairOf(coinOf(store, 'savings', 'eth'))).toEqual(savingsEth);
      expect(coinOf(store, 'main', 'eth').totalAmount).toBe('5');
    });
  },
);

// A swap can pay out to it.
it('refreshes the open wallet too after a payment of another one', async () => {
  const store = makeStore();
  await store.dispatch(
    sendFunds({
      to: '0x1',
      amount: '1',
      currentCoin: coinOf(store, 'savings', 'eth'),
      currentWallet: walletOf('savings'),
    }),
  );
  await settle();
  expect(coinOf(store, 'main', 'atom').totalAmount).toBe('5');
  expect(coinOf(store, 'savings', 'eth').totalAmount).toBe('5');
});

it('signs a sale with the phrase of the wallet that holds the coin', async () => {
  const store = makeStore();
  await store.dispatch(
    sendFunds({
      to: 'cosmos1',
      amount: '1',
      currentCoin: coinOf(store, 'savings', 'atom'),
    }),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({phrase: 'phrase of savings'}),
  );
});

describe('the refresh of one coin', () => {
  it('writes nothing when it was of another address than the wallet has', async () => {
    const store = makeStore();
    const before = coinOf(store, 'main', 'eth');
    await store.dispatch(
      refreshCurrentCoin({currentCoin: coinOf(store, 'savings', 'eth')}),
    );
    expect(coinOf(store, 'main', 'eth')).toBe(before);
  });

  it('takes the new address when the refresh itself moves the coin', async () => {
    const store = makeStore();
    getCoin.mockResolvedValue({
      address: 'moved',
      privateKey: 'key',
      getBalance: async () => '5',
    });
    await store.dispatch(refreshCurrentCoin({}));
    expect(coinOf(store, 'main', 'eth').address).toBe('moved');
  });

  it('writes nothing when the named wallet is gone', async () => {
    const store = makeStore();
    const before = store.getState().wallets.allWallets;
    await store.dispatch(
      refreshCurrentCoin({
        walletClientId: 'gone',
        currentCoin: coinOf(store, 'main', 'eth'),
      }),
    );
    expect(store.getState().wallets.allWallets).toEqual(before);
  });
});

it.each([
  ['there is no wallet', []],
  ['the wallet was deleted meanwhile', [walletOf('savings')]],
])('a refresh of all coins changes nothing when %s', async (_, wallets) => {
  const store = makeStore(wallets);
  const before = store.getState().wallets.allWallets;
  // Dispatched as the refresh ends, so that the wallet is already gone.
  store.dispatch(
    refreshCoins.fulfilled(
      {coinData: walletOf('main').coins, currentWalletClientId: 'main'},
      'request',
      undefined,
    ),
  );
  await store.dispatch(refreshCoins());
  expect(store.getState().wallets.allWallets).toEqual(before);
});

describe('what changes while all coins are refreshed', () => {
  const EDIT = 'test/edit';
  // The refresh waits for the prices; the edit lands before they come.
  const refreshWith = async (edit, coins = walletOf('main').coins) => {
    const initial = makeStore([{...walletOf('main'), coins}]).getState();
    const store = configureStore({
      reducer: (state = initial, action) =>
        action.type === EDIT
          ? {
              ...state,
              wallets: {
                ...state.wallets,
                allWallets: state.wallets.allWallets.map(wallet =>
                  wallet.clientId === 'main'
                    ? {...wallet, coins: action.edit(wallet.coins)}
                    : wallet,
                ),
              },
            }
          : {
              ...state,
              wallets: walletsSlice.reducer(state.wallets, action),
            },
      middleware: gdm => gdm({serializableCheck: false, immutableCheck: false}),
    });
    let answerPrice;
    getPrice.mockReturnValueOnce(
      new Promise(resolve => {
        answerPrice = resolve;
      }),
    );
    const running = store.dispatch(refreshCoins());
    store.dispatch({type: EDIT, edit});
    answerPrice({ETH: 1, ATOM: 1});
    await running;
    return coinsOf(store, 'main');
  };
  const change = (_id, fields) => coins =>
    coins.map(item => (item._id === _id ? {...item, ...fields} : item));

  it('keeps a coin that was added, and does not bring back one that was removed', async () => {
    const added = coin('bnb', 'binance_smart_chain', 'main');
    const coins = await refreshWith(old => [old[0], added]);
    expect(coins.map(item => item._id)).toEqual(['eth', 'bnb']);
    expect(coins[1]).toEqual(added);
    expect(coins[0].totalAmount).toBe('5');
  });

  it('keeps an address that was picked', async () => {
    const picked = {address: 'picked', privateKey: 'its key', totalAmount: '9'};
    const [eth, atom] = await refreshWith(change('eth', picked));
    expect(eth).toMatchObject(picked);
    expect(atom.totalAmount).toBe('5');
  });

  // Taken over without its addresses, the search would never run again.
  it('keeps no finished search for old addresses when it keeps another list', async () => {
    getCoin.mockImplementation(async (phrase, item) => ({
      address: item.address,
      privateKey: item.privateKey,
      getBalance: async () => ({
        totalBalance: '5',
        deriveAddresses: [{address: 'an old one'}],
        isLegacyScanDone: true,
      }),
    }));
    const btc = () => coin('btc', 'bitcoin', 'main', {deriveAddresses: []});
    const refreshBitcoin = async edit => {
      const [refreshed] = await refreshWith(edit, [btc()]);
      return [refreshed.deriveAddresses, refreshed.isLegacyScanDone];
    };
    expect(await refreshBitcoin(coins => coins)).toEqual([
      [{address: 'an old one'}],
      true,
    ]);
    const deriveAddresses = [{address: 'custom'}];
    expect(await refreshBitcoin(change('btc', {deriveAddresses}))).toEqual([
      deriveAddresses,
      undefined,
    ]);
  });

  it.each([
    ['a coin that was switched off', {isInWallet: false}],
    ['a history that was opened', {transactions: [{link: 'a'}]}],
    ['a staking list that was opened', {staking: [{amount: '1'}]}],
    ['coins to pick from that were loaded', {UTXOs: [{txid: 'a'}]}],
    ['a custom address that was added', {deriveAddresses: [{address: 'c'}]}],
  ])('keeps %s, and takes the new balance', async (_, fields) => {
    const [eth] = await refreshWith(change('eth', fields));
    expect(eth).toMatchObject({...fields, totalAmount: '5'});
  });
});
