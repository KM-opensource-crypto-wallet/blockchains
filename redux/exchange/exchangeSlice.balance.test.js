/**
 * The same coin has the same _id in every wallet: a balance that arrives after
 * the user picked the coin of another wallet is not that wallet's balance.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/exchange/exchangeSlice.balance.test.js
 */
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  createExchange: jest.fn(),
  getExchangeQuote: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice',
  () => ({
    calculateEstimateFee: jest.fn(),
    updateCurrentTransferData: jest.fn(),
  }),
);
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  refreshCurrentCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  getNativeCoin: jest.fn(),
}));

import {configureStore} from '@reduxjs/toolkit';
import {refreshCurrentCoin} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {
  exchangeSlice,
  refreshExchangeFromBalance,
  setExchangeFields,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';

const coinOf = owner => ({_id: 'eth', address: `address of ${owner}`});

const refreshWhile = async change => {
  const store = configureStore({
    reducer: {
      exchange: exchangeSlice.reducer,
      currentTransfer: () => ({transferData: {}}),
    },
  });
  store.dispatch(
    setExchangeFields({
      selectedFromAsset: coinOf('main'),
      selectedFromWallet: {clientId: 'main'},
    }),
  );
  let answer;
  refreshCurrentCoin.mockReturnValue(() => ({
    unwrap: () =>
      new Promise(resolve => {
        answer = resolve;
      }),
  }));
  const running = store.dispatch(refreshExchangeFromBalance());
  await new Promise(resolve => setImmediate(resolve));
  change(store);
  answer({updatedCurrentCoin: {...coinOf('main'), totalAmount: '5'}});
  await running;
  return store.getState().exchange;
};

it('shows the new balance of the coin', async () => {
  const exchange = await refreshWhile(() => {});
  expect(exchange.selectedFromAsset.totalAmount).toBe('5');
  expect(exchange.fromBalanceLoading).toBe(false);
});

it('drops it when the same coin of another wallet was picked meanwhile', async () => {
  const exchange = await refreshWhile(store =>
    store.dispatch(
      setExchangeFields({
        selectedFromAsset: coinOf('savings'),
        selectedFromWallet: {clientId: 'savings'},
      }),
    ),
  );
  expect(exchange.selectedFromAsset).toEqual(coinOf('savings'));
  expect(exchange.fromBalanceLoading).toBe(false);
});
