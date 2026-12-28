/**
 * What may change while a swap order, or the approval for it, is worked out.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/exchange/exchangeSlice.late.test.js
 */
import {configureStore} from '@reduxjs/toolkit';
import {
  createExchange,
  getExchangeQuote,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {getChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  calculateExchange,
  exchangeSlice,
  fetchExchangeAllowance,
  fetchExchangeApproveEstimationFee,
  fetchExchangeQuotes,
  setExchangeFields,
  updateExchangeApproveFees,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';

jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  createExchange: jest.fn(),
  getExchangeQuote: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice',
  () => ({
    calculateEstimateFee: jest.fn(),
    updateCurrentTransferData: payload => ({type: 'test/transfer', payload}),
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
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const A = n => `0x${String(n).repeat(40)}`;
const usdt = {
  _id: 'usdt',
  chain_name: 'ethereum',
  symbol: 'USDT',
  type: 'token',
  contractAddress: A(3),
  address: A(2),
  decimal: 6,
};
const eth = {
  _id: 'eth',
  chain_name: 'ethereum',
  symbol: 'ETH',
  type: 'coin',
  address: A(2),
  decimal: 18,
};
const bnb = {
  ...eth,
  _id: 'bnb',
  symbol: 'BNB',
  chain_name: 'binance_smart_chain',
};
const wallet = {clientId: 'w1', walletName: 'W', coins: [usdt, eth, bnb]};
const swapData = {spender: A(4), to: A(4)};

const makeStore = exchange =>
  configureStore({
    reducer: {
      exchange: exchangeSlice.reducer,
      wallets: (state = {allWallets: [wallet], currentWalletClientId: 'w1'}) =>
        state,
      customRpc: (state = {}) => state,
      currentTransfer: (state = {transferData: {swapData}}, {type, payload}) =>
        type === 'test/transfer' ? {transferData: payload} : state,
    },
    preloadedState: {
      exchange: {
        ...exchangeSlice.getInitialState(),
        selectedFromAsset: usdt,
        selectedToAsset: eth,
        selectedFromWallet: wallet,
        amountFrom: '1',
        ...exchange,
      },
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
  });
const flush = () => new Promise(resolve => setImmediate(resolve));
/** A function whose answers the test gives by hand: `answers[0](value)`. */
const byHand = () => {
  const answers = [];
  const fn = jest.fn(() => new Promise(resolve => answers.push(resolve)));
  return {fn, answers};
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => console.error.mockRestore());

describe('the coins of an order', () => {
  const order = {
    status: 200,
    data: {swapData, amount: '1', amountTo: '0.5'},
  };
  const makeOrder = async whileWaiting => {
    const {fn, answers} = byHand();
    createExchange.mockImplementation(fn);
    const store = makeStore({
      selectedCoinFromOptions: {value: 'usdt'},
      selectedCoinToOptions: {value: 'eth'},
    });
    const running = store.dispatch(calculateExchange());
    await flush();
    store.dispatch(setExchangeFields(whileWaiting));
    answers[0](order);
    await running;
    return store.getState();
  };

  it('come back when another coin was picked while it was made', async () => {
    const {exchange, currentTransfer} = await makeOrder({
      selectedCoinFromOptions: {value: 'bnb'},
      selectedFromAsset: bnb,
      selectedCoinToOptions: {value: 'usdt'},
      selectedToAsset: usdt,
    });
    expect(currentTransfer.transferData.currentCoin).toBe(usdt);
    expect(exchange).toMatchObject({
      selectedCoinFromOptions: {value: 'usdt'},
      selectedFromAsset: {_id: 'usdt'},
      selectedCoinToOptions: {value: 'eth'},
      selectedToAsset: {_id: 'eth'},
      success: true,
    });
  });

  it.each([
    ['locked', {type: 'wallets/clearWalletSecrets'}],
    [
      'the paying wallet hidden',
      {type: 'wallets/clearWalletKeys', payload: {clientIds: ['w1']}},
    ],
    [
      'the paying wallet deleted',
      {type: 'wallets/deleteWallet', payload: 'w1'},
    ],
  ])(
    'do not come back once the form was closed (%s), also when another coin was picked since',
    async (_, closing) => {
      const {fn, answers} = byHand();
      createExchange.mockImplementation(fn);
      const store = makeStore();
      const running = store.dispatch(calculateExchange());
      await flush();
      store.dispatch(closing);
      const other = {clientId: 'w3', walletName: 'Other', coins: []};
      store.dispatch(
        setExchangeFields({selectedFromAsset: bnb, selectedFromWallet: other}),
      );
      answers[0](order);
      await running;
      const {exchange, currentTransfer} = store.getState();
      expect(exchange.selectedFromWallet).toEqual(other);
      expect(exchange.selectedFromAsset._id).toBe('bnb');
      expect(exchange.success).toBeFalsy();
      expect(currentTransfer.transferData.currentCoin).toBeUndefined();
    },
  );

  it('keep a balance that was read while it was made', async () => {
    const {exchange} = await makeOrder({
      selectedFromAsset: {...usdt, totalAmount: '77'},
    });
    expect(exchange.selectedFromAsset.totalAmount).toBe('77');
  });
});

// A slippage changed at the last moment asks for new offers.
it('offers that come after the order change nothing in it', async () => {
  const offer = (providerName, toAmount) => ({providerName, toAmount});
  createExchange.mockResolvedValue({
    status: 200,
    data: {swapData, amount: '1', amountTo: '0.5'},
  });
  const {fn, answers} = byHand();
  getExchangeQuote.mockImplementation(fn);
  const store = makeStore({selectedExchangeChain: offer('mine', '0.5')});
  const asked = store.dispatch(fetchExchangeQuotes({amount: '1'}));
  await store.dispatch(calculateExchange());
  answers[0]({data: [offer('mine', '0.4'), offer('other', '0.9')]});
  await asked;
  expect(store.getState().exchange).toMatchObject({
    selectedExchangeChain: {providerName: 'mine'},
    amountTo: '0.5',
    isQuoteFetching: false,
  });
});

describe('late answers of the approval', () => {
  const allowanceData = {
    spender: A(4),
    allowanceFormatted: '0',
    estimateGas: '50000',
  };
  const feeOf = transactionFee => ({
    fee: transactionFee,
    gasFee: 1n,
    estimateGas: 50000n,
  });
  const estimates = () => {
    const {fn, answers} = byHand();
    const chain = {getEstimateFeForAllowanceApprove: fn};
    getNativeCoin.mockResolvedValue(chain);
    getChain.mockReturnValue(chain);
    return answers;
  };

  it('a fee the user chose is not replaced by an answer asked before', async () => {
    const answers = estimates();
    const store = makeStore({allowanceData});
    const running = store.dispatch(fetchExchangeApproveEstimationFee({}));
    await flush();
    expect(answers).toHaveLength(1);
    store.dispatch(
      updateExchangeApproveFees({
        gasPrice: '7',
        convertedChainName: 'ethereum',
      }),
    );
    answers[0](feeOf('9'));
    await running;

    expect(store.getState().exchange.allowanceData).toMatchObject({
      gasFee: '7000000000',
      transactionFee: '0.00035',
    });
  });

  it('the newest fee counts, whatever answers last', async () => {
    const answers = estimates();
    const store = makeStore({allowanceData});
    const older = store.dispatch(fetchExchangeApproveEstimationFee({}));
    await flush();
    const newer = store.dispatch(fetchExchangeApproveEstimationFee({}));
    await flush();
    answers[1](feeOf('2'));
    await newer;
    answers[0](feeOf('1'));
    await older;

    expect(store.getState().exchange.allowanceData.transactionFee).toBe('2');
  });

  it('the newest allowance counts, and keeps nothing of the one before', async () => {
    const {fn, answers} = byHand();
    getNativeCoin.mockResolvedValue({readAllowance: fn});
    getChain.mockReturnValue({readAllowance: fn});
    const answer = allowance => ({
      allowance,
      required: 1000000n,
      isApproved: false,
      needsReset: false,
    });
    const store = makeStore();
    const older = store.dispatch(fetchExchangeAllowance());
    await flush();
    const newer = store.dispatch(fetchExchangeAllowance());
    await flush();
    expect(answers).toHaveLength(2);
    answers[1](answer(2000000n));
    await newer;
    answers[0](answer(1000000n));
    await older;

    expect(store.getState().exchange).toMatchObject({
      allowanceLoading: false,
      allowanceData: {allowanceFormatted: '2.0'},
    });
  });
});
