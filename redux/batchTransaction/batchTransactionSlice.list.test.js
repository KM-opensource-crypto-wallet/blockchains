/**
 * The list of the batch screen is what "Next" sends: it must be the open
 * wallet's, of the newest request, and never one from before a failure.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/batchTransaction/batchTransactionSlice.list.test.js
 */
import {configureStore} from '@reduxjs/toolkit';
import {
  addBatchTransaction,
  batchTransactionSlice,
  initializeFilters,
} from 'dok-wallet-blockchain-networks/redux/batchTransaction/batchTransactionSlice';
import {
  fetchBatchTransactionBalances,
  getNativeCoin,
} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {getPrice} from 'dok-wallet-blockchain-networks/service/coinMarketCap';

let mockWalletId;
let mockCoins;
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  BALANCES_UNKNOWN_MESSAGE:
    'The balances could not be read. Check your connection and open the batch again.',
  fetchBatchTransactionBalances: jest.fn(),
  getNativeCoin: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/wallets/walletsSelector',
  () => ({
    selectCurrentWallet: () => ({clientId: mockWalletId, coins: mockCoins}),
    selectCurrentWalletClientId: () => mockWalletId,
  }),
);
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/settings/settingsSelectors',
  () => ({getLocalCurrency: () => 'USD'}),
);
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  createBalanceKey: coin => `${coin?.chain_name}_${coin?.address}`,
  getCustomizePublicAddress: address => address,
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const payment = (id, chain_name, address, amount = '1') => ({
  transactionId: id,
  chain_name,
  coinInfo: {chain_name, address, symbol: 'ETH'},
  transferData: {amount},
});
const QUEUED = {
  w1: [
    payment('w1-eth', 'ethereum', '0xa1'),
    payment('w1-base', 'base', '0xa1'),
  ],
  w2: [payment('w2-eth', 'ethereum', '0xb2')],
};

let store;
const batch = () => store.getState().batchTransaction;
const listed = () =>
  batch().filteredData.filteredTransactions.map(tx => tx.transactionId);
const load = extra =>
  store.dispatch(initializeFilters({isFetchDetails: true, ...extra}));

beforeEach(() => {
  mockWalletId = 'w1';
  mockCoins = [];
  getPrice.mockReset().mockResolvedValue({ETH: 2000});
  fetchBatchTransactionBalances.mockReset().mockResolvedValue({
    ethereum_0xa1: '5',
    base_0xa1: '5',
    ethereum_0xb2: '5',
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const {reducer, getInitialState} = batchTransactionSlice;
  store = configureStore({
    reducer: {batchTransaction: reducer},
    preloadedState: {
      batchTransaction: {...getInitialState(), transactions: QUEUED},
    },
    middleware: get => get({serializableCheck: false}),
  });
});
afterEach(() => jest.restoreAllMocks());

it('shows the payments of the open wallet, ready to send', async () => {
  await load();
  expect(listed()).toEqual(['w1-eth']);
  expect(batch().isValid).toBe(true);
});

it('drops the list at once when another wallet is open', async () => {
  await load();
  mockWalletId = 'w2';
  let answer;
  fetchBatchTransactionBalances.mockReturnValue(
    new Promise(resolve => {
      answer = resolve;
    }),
  );
  const pending = load();
  expect(listed()).toEqual([]);
  expect(batch().isValid).toBe(false);
  answer({ethereum_0xb2: '5'});
  await pending;
  expect(listed()).toEqual(['w2-eth']);
  expect(batch().isValid).toBe(true);
});

it('ignores the answer for the wallet before', async () => {
  let answerOld;
  fetchBatchTransactionBalances.mockReturnValueOnce(
    new Promise(resolve => {
      answerOld = resolve;
    }),
  );
  const old = load();
  mockWalletId = 'w2';
  await load();
  answerOld({ethereum_0xa1: '5'});
  await old;
  expect(listed()).toEqual(['w2-eth']);
});

// A filter left from another wallet, or whose last payment was removed.
it.each([
  [
    'an address of another wallet',
    {selectedChain: 'ethereum', selectedAddress: '0xb2'},
    'w1-eth',
  ],
  [
    'a network without payments',
    {selectedChain: 'polygon', selectedAddress: '0xa1'},
    'w1-eth',
  ],
  [
    'the picked one',
    {selectedChain: 'base', selectedAddress: '0xa1'},
    'w1-base',
  ],
  ['a network only', {selectedChain: 'base'}, 'w1-base'],
])('filters by %s', async (_, filter, expected) => {
  await load(filter);
  expect(listed()).toEqual([expected]);
});

it('keeps the list but does not send when the balances are unknown', async () => {
  fetchBatchTransactionBalances.mockRejectedValue(new Error('no answer'));
  await load();
  expect(listed()).toEqual(['w1-eth']);
  expect(batch().isValid).toBe(false);
  expect(batch().invalid_reason).toBe(
    'The balances could not be read. Check your connection and open the batch again.',
  );
});

it('says so when the balance is too low', async () => {
  fetchBatchTransactionBalances.mockResolvedValue({ethereum_0xa1: '0.5'});
  await load();
  expect(batch().isValid).toBe(false);
  expect(batch().filteredData.filteredTransactions[0]).toMatchObject({
    is_exceed_balance: true,
    require_amount: '0.5',
  });
});

it('sends also without prices', async () => {
  getPrice.mockRejectedValue(new Error('no prices'));
  await load();
  expect(listed()).toEqual(['w1-eth']);
  expect(batch().isValid).toBe(true);
});

it('says so when the batch could not be loaded', async () => {
  await load({
    transactions: [
      {
        get coinInfo() {
          throw new Error('unreadable');
        },
      },
    ],
  });
  expect(listed()).toEqual([]);
  expect(batch().isValid).toBe(false);
  expect(batch().invalid_reason).toMatch(/could not be loaded/);
});

// A token the user added by contract: its ticker is no proof of its price.
it('keeps the mark of an unverified ticker', async () => {
  getNativeCoin.mockResolvedValue({createCall: async () => ({to: '0x1'})});
  const action = await store.dispatch(
    addBatchTransaction({
      transactionId: 'new',
      selectedCoin: {
        chain_name: 'ethereum',
        address: '0xa1',
        symbol: 'USDT',
        isUnverifiedTicker: true,
      },
      transferData: {amount: '1'},
    }),
  );
  expect(action.payload.transaction.coinInfo.isUnverifiedTicker).toBe(true);
});

it('knows an unverified ticker also in a payment saved without the mark', async () => {
  const value = () =>
    batch().filteredData.filteredTransactions[0].transferData.fiatAmount;
  await load();
  expect(value()).toBe('2000.00');
  // The real coin of the same name says nothing about this one.
  mockCoins = [
    {
      symbol: 'ETH',
      chain_name: 'ethereum',
      contractAddress: '0xfa',
      isUnverifiedTicker: true,
    },
  ];
  await load();
  expect(value()).toBe('2000.00');
  mockCoins = [
    {symbol: 'ETH', chain_name: 'ethereum', isUnverifiedTicker: true},
  ];
  await load();
  expect(value()).toBe('0');
});
