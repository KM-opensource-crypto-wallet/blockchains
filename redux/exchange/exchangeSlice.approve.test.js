/**
 * A failed approval says what failed in the title and why in the message.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/exchange/exchangeSlice.approve.test.js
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
jest.mock('services/logger', () => ({captureError: jest.fn()}), {
  virtual: true,
});
jest.mock('utils/toast', () => ({showToast: jest.fn()}), {virtual: true});

import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  approveExchangePermit2,
  approveSwapAllowance,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';
import {showToast} from 'utils/toast';

const SPENDER = '0x1111111111111111111111111111111111111111';
const REASON =
  'The node refused this approval: insufficient funds for the network fee.';

const run = thunk =>
  thunk({type: 'unlimited'})(
    jest.fn(),
    () => ({
      exchange: {
        selectedFromAsset: {
          chain_name: 'ethereum',
          symbol: 'USDT',
          contractAddress: '0x3333333333333333333333333333333333333333',
          address: '0x2222222222222222222222222222222222222222',
          decimal: 6,
        },
        selectedFromWallet: {clientId: 'w1'},
        amountFrom: '1',
        allowanceData: {spender: SPENDER, allowanceFormatted: '0'},
        permitAllowanceData: {spender: SPENDER},
      },
      currentTransfer: {
        transferData: {swapData: {spender: SPENDER, to: SPENDER}},
      },
    }),
    undefined,
  );

describe('approval toasts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getNativeCoin.mockRejectedValue(new Error(REASON));
  });

  it.each([
    ['approveSwapAllowance', approveSwapAllowance, 'Approval failed'],
    [
      'approveExchangePermit2',
      approveExchangePermit2,
      'Permit approval failed',
    ],
  ])('%s shows a title and the reason', async (_, thunk, title) => {
    const action = await run(thunk);
    expect(action.payload).toBe(REASON);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith({
      type: 'errorToast',
      title,
      message: REASON,
    });
  });
});
