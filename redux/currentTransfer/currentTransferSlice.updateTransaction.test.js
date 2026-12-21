/**
 * The Speed up / Cancel screen shows one fee for each action, each quoted
 * from the replacement that action would sign (with the pending hash, so the
 * original fee is the floor).
 *
 *   npx jest dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice.updateTransaction.test.js
 */
import {configureStore} from '@reduxjs/toolkit';
import {
  calculateEstimateFeeForPendingTransaction,
  currentTransferSlice,
  fetchTransactionData,
  setPendingTransferData,
} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';

jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  fetchBatchTransactionBalances: jest.fn(),
  getNativeCoin: jest.fn(),
}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

const HASH = `0x${'ab'.repeat(32)}`;
const sent = {
  txHash: HASH,
  from: '0x2222222222222222222222222222222222222222',
  to: '0x1111111111111111111111111111111111111111',
  value: '1000',
  data: '0x',
  nonce: 7,
};

const makeStore = () =>
  configureStore({
    reducer: {
      currentTransfer: currentTransferSlice.reducer,
      wallets: (state = {allWallets: []}) => state,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
  });

const fetchWith = async quote => {
  const getEstimateFeeForPendingTransaction = jest.fn(quote);
  getNativeCoin.mockResolvedValue({
    getTransactionForUpdate: jest.fn(async () => ({
      extraPendingTransactionData: sent,
    })),
    getEstimateFeeForPendingTransaction,
  });
  const store = makeStore();
  await store.dispatch(fetchTransactionData({txHash: HASH}));
  return {
    data: store.getState().currentTransfer.updateTransactionData,
    calls: getEstimateFeeForPendingTransaction.mock.calls.map(([arg]) => arg),
  };
};

describe('fetchTransactionData fees', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('quotes Speed up and Cancel separately, each for its own replacement', async () => {
    const {data, calls} = await fetchWith(async ({isCancelTransaction}) => ({
      fee: isCancelTransaction ? '0.001' : '0.003',
    }));
    expect(data).toMatchObject({
      success: true,
      cancelFee: '0.001',
      speedUpFee: '0.003',
    });
    expect(calls).toEqual(
      [true, false].map(isCancelTransaction => ({
        fromAddress: sent.from,
        toAddress: sent.to,
        value: sent.value,
        data: sent.data,
        nonce: sent.nonce,
        pendingTxHash: HASH,
        isCancelTransaction,
      })),
    );
  });

  it('still offers Cancel when a Speed up cannot be quoted', async () => {
    const {data} = await fetchWith(async ({isCancelTransaction}) => {
      if (!isCancelTransaction) {
        throw new Error('execution reverted');
      }
      return {fee: '0.001'};
    });
    expect(data).toMatchObject({
      success: true,
      cancelFee: '0.001',
      speedUpFee: null,
    });
  });

  it('keeps the gas limit and fee caps each quote signs', async () => {
    const {data} = await fetchWith(async ({isCancelTransaction}) => ({
      fee: '0.001',
      quoted: {
        gasLimit: isCancelTransaction ? '21000' : '60000',
        maxFeePerGas: '5',
      },
    }));
    expect(data.cancelQuoted).toEqual({gasLimit: '21000', maxFeePerGas: '5'});
    expect(data.speedUpQuoted).toEqual({gasLimit: '60000', maxFeePerGas: '5'});
  });

  it('fails when even a Cancel cannot be quoted', async () => {
    const {data} = await fetchWith(async () => {
      throw new Error('nodes down');
    });
    expect(data).toMatchObject({
      success: false,
      cancelFee: null,
      speedUpFee: null,
    });
  });
});

describe('calculateEstimateFeeForPendingTransaction', () => {
  const OLD = {gasLimit: '1', maxFeePerGas: '1'};
  const quoteWith = async quote => {
    getNativeCoin.mockResolvedValue({
      getEstimateFeeForPendingTransaction: jest.fn(quote),
    });
    const store = makeStore();
    store.dispatch(setPendingTransferData({quoted: OLD}));
    await store.dispatch(
      calculateEstimateFeeForPendingTransaction({isCancelTransaction: true}),
    );
    return store.getState().currentTransfer.pendingTransferData;
  };
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('keeps the caps of the fee it shows', async () => {
    const quoted = {gasLimit: '21000', maxFeePerGas: '5'};
    const data = await quoteWith(async () => ({fee: '0.001', quoted}));
    expect(data).toMatchObject({transactionFee: '0.001', quoted});
  });

  it('drops the caps of an earlier quote when this one fails', async () => {
    const data = await quoteWith(async () => {
      throw new Error('nodes down');
    });
    expect(data.quoted).toBeNull();
  });
});
