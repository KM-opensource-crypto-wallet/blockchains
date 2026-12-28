/**
 * The swap history belongs to one wallet: the open one for the list, the one
 * that paid for the details.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/exchangeHistory/exchangeHistorySlice.test.js
 */
import {configureStore} from '@reduxjs/toolkit';
import {
  exchangeHistorySlice,
  fetchExchangeTransactionDetails,
  fetchExchangeTransactions,
  fetchMoreExchangeTransactions,
} from 'dok-wallet-blockchain-networks/redux/exchangeHistory/exchangeHistorySlice';
import {selectExchangeTransactions} from 'dok-wallet-blockchain-networks/redux/exchangeHistory/exchangeHistorySelectors';
import {
  getExchangeTransactionById,
  getExchangeTransactions,
} from 'dok-wallet-blockchain-networks/service/dokApi';

let mockWalletId;
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  getExchangeTransactions: jest.fn(),
  getExchangeTransactionById: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/wallets/walletsSelector',
  () => ({
    selectCurrentWalletClientId: () => mockWalletId,
    selectAllWallets: () => [
      {clientId: 'w1'},
      {clientId: 'w2'},
      {clientId: 'hidden', isLocked: true},
    ],
    isWalletHiddenAndLocked: wallet => !!wallet?.isLocked,
  }),
);

const page = (id, totalPages = 2) => ({
  data: {items: [{_id: id}], meta: {currentPage: 1, totalPages}},
});
let store;
let answers;
const listed = () =>
  selectExchangeTransactions(store.getState()).map(t => t._id);

beforeEach(() => {
  mockWalletId = 'w1';
  answers = [];
  getExchangeTransactions
    .mockReset()
    .mockImplementation(() => new Promise(resolve => answers.push(resolve)));
  getExchangeTransactionById.mockReset().mockResolvedValue({data: {_id: 'x'}});
  store = configureStore({
    reducer: {exchangeHistory: exchangeHistorySlice.reducer},
  });
});

const loadFirst = async () => {
  const loading = store.dispatch(fetchExchangeTransactions());
  answers.at(-1)(page('of w1'));
  await loading;
};

it('shows the swaps of no other wallet, not even while it loads', async () => {
  await loadFirst();
  expect(listed()).toEqual(['of w1']);
  mockWalletId = 'w2';
  expect(listed()).toEqual([]);
  const loading = store.dispatch(fetchExchangeTransactions());
  expect(store.getState().exchangeHistory.transactions).toEqual([]);
  answers.at(-1)(page('of w2'));
  await loading;
  expect(listed()).toEqual(['of w2']);
});

it('adds no further page of another wallet', async () => {
  await loadFirst();
  mockWalletId = 'w2';
  await store.dispatch(fetchMoreExchangeTransactions());
  expect(getExchangeTransactions).toHaveBeenCalledTimes(1);
  mockWalletId = 'w1';
  const more = store.dispatch(fetchMoreExchangeTransactions());
  mockWalletId = 'w2';
  const loading = store.dispatch(fetchExchangeTransactions());
  answers[1](page('more of w1'));
  await more;
  answers[2](page('of w2'));
  await loading;
  expect(listed()).toEqual(['of w2']);
});

it('keeps the list during a refresh of the same wallet', async () => {
  await loadFirst();
  store.dispatch(fetchExchangeTransactions({refresh: true}));
  expect(listed()).toEqual(['of w1']);
});

describe('the details', () => {
  const open = arg => store.dispatch(fetchExchangeTransactionDetails(arg));

  it('are asked for the wallet that paid', async () => {
    await open({id: 'x', walletClientId: 'w2'});
    expect(getExchangeTransactionById).toHaveBeenLastCalledWith('x', 'w2');
    await open({id: 'x'});
    expect(getExchangeTransactionById).toHaveBeenLastCalledWith('x', 'w1');
  });

  it('go when the wallet is hidden while they are open', async () => {
    const shown = () => store.getState().exchangeHistory.currentTransaction;
    await open({id: 'x', walletClientId: 'w2'});
    expect(shown()).toEqual({_id: 'x'});
    // The network fails: what is shown stays.
    getExchangeTransactionById.mockRejectedValueOnce(new Error('504'));
    await open({id: 'x', walletClientId: 'w2'});
    expect(shown()).toEqual({_id: 'x'});
    await open({id: 'x', walletClientId: 'hidden'});
    expect(shown()).toBeNull();
  });

  it.each(['hidden', 'gone'])(
    'are not asked for a wallet that is %s',
    async id => {
      const action = await open({id: 'x', walletClientId: id});
      expect(action.payload).toBe('No wallet selected');
      expect(getExchangeTransactionById).not.toHaveBeenCalled();
    },
  );
});
