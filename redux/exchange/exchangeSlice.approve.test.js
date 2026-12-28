/**
 * The approval of a swap: a failed one says what failed in the title and why
 * in the message, and it is for the amount and the wallet of the swap.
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
  getCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/wallet.service', () => ({
  getNativeCoin: jest.fn(),
}));
jest.mock('services/logger', () => ({captureError: jest.fn()}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  approveExchangePermit2,
  approveSwapAllowance,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';
import {showToast} from 'utils/toast';
import {markMaybeSent} from 'dok-wallet-blockchain-networks/helper/sendErrors';

const SPENDER = '0x1111111111111111111111111111111111111111';
const REASON =
  'The node refused this approval: insufficient funds for the network fee.';

const run = (thunk, {type = 'unlimited', coin, state} = {}) =>
  thunk({type})(
    jest.fn(),
    () => ({
      exchange: {
        selectedFromAsset: {
          chain_name: 'ethereum',
          symbol: 'USDT',
          contractAddress: '0x3333333333333333333333333333333333333333',
          address: '0x2222222222222222222222222222222222222222',
          decimal: 6,
          ...coin,
        },
        selectedFromWallet: {clientId: 'w1'},
        amountFrom: '1',
        allowanceData: {spender: SPENDER, allowanceFormatted: '0'},
        permitAllowanceData: {spender: SPENDER},
      },
      currentTransfer: {
        transferData: {swapData: {spender: SPENDER, to: SPENDER}},
      },
      ...state,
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

  it.each([approveSwapAllowance, approveExchangePermit2])(
    'an approval that may have been sent is not called failed (%#)',
    async thunk => {
      getNativeCoin.mockRejectedValue(markMaybeSent(new Error('timeout')));
      await run(thunk);
      expect(showToast.mock.lastCall[0]).toMatchObject({
        type: 'warningToast',
        title: 'Approval not confirmed',
      });
    },
  );
});

describe('the approval of a swap', () => {
  let approve;
  beforeEach(() => {
    jest.clearAllMocks();
    approve = jest.fn(async () => ({}));
  });

  it.each([
    ['of a token without decimals', 0, 1n],
    ['of a token with 6 decimals', 6, 1000000n],
    ['of a token that names no decimals', undefined, 10n ** 18n],
  ])('is for the typed amount %s', async (_, decimal, amountInWei) => {
    getNativeCoin.mockResolvedValue({approve});
    await run(approveSwapAllowance, {type: 'exact', coin: {decimal}});
    expect(approve.mock.calls[0][0].amountInWei).toBe(amountInWei);
  });

  // The form keeps a copy of the wallet without its phrase.
  it('uses the phrase and the own node of the paying wallet, not of the open one', async () => {
    getNativeCoin.mockImplementation(
      jest.requireActual(
        'dok-wallet-blockchain-networks/service/wallet.service',
      ).getNativeCoin,
    );
    getCoin.mockResolvedValue({approve});
    await run(approveSwapAllowance, {
      state: {
        wallets: {
          allWallets: [
            {clientId: 'open', phrase: 'phrase of the open wallet'},
            {clientId: 'w1', phrase: 'phrase of the paying wallet'},
          ],
          currentWalletClientId: 'open',
        },
        customRpc: {
          customRpcList: {
            ethereum_open: {customRpcUrl: 'https://open.example'},
            ethereum_w1: {customRpcUrl: 'https://paying.example'},
          },
        },
      },
    });
    const [phrase, , , wallet, customRpcUrl] = getCoin.mock.calls[0];
    expect(phrase).toBe('phrase of the paying wallet');
    expect(wallet.clientId).toBe('w1');
    expect(customRpcUrl).toBe('https://paying.example');
    expect(approve).toHaveBeenCalledTimes(1);
  });
});
