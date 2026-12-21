// calculateExchange keeps a provider's swap memo only when it pays out to the
// address the user chose (helper/swapMemo.js).
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  createExchange: jest.fn(),
  getExchangeQuote: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice',
  () => ({
    calculateEstimateFee: payload => ({type: 'test/estimate', payload}),
    updateCurrentTransferData: payload => ({type: 'test/update', payload}),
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

import {Buffer} from 'buffer';
import {createExchange} from 'dok-wallet-blockchain-networks/service/dokApi';
import {calculateExchange} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';

const OWN = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const memoFor = address =>
  Buffer.from(`=:ETH.ETH:${address}:0`, 'utf8').toString('hex');

const run = async memo => {
  createExchange.mockResolvedValue({
    status: 200,
    data: {amount: '0.01', depositAddress: 'bc1qvault', memo},
  });
  const dispatched = [];
  const getState = () => ({
    exchange: {
      selectedFromAsset: {chain_name: 'bitcoin', symbol: 'BTC', decimal: 8},
      selectedToAsset: {chain_name: 'ethereum', symbol: 'ETH', address: OWN},
      selectedFromWallet: {clientId: 'w1'},
      amountFrom: '0.01',
      customOption: 'Wallet',
    },
  });
  const result = await calculateExchange()(
    a => dispatched.push(a),
    getState,
    undefined,
  );
  return {
    result,
    update: dispatched.find(a => a.type === 'test/update')?.payload,
  };
};

describe('calculateExchange swap memo', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('keeps a memo that pays out to the chosen address', async () => {
    const {result, update} = await run(memoFor(OWN));
    expect(result.error).toBeUndefined();
    expect(update.memo).toBe(memoFor(OWN));
  });

  it('stops a swap whose memo pays out elsewhere', async () => {
    const {result, update} = await run(memoFor(OTHER));
    expect(result.payload).toMatch(/^The swap was stopped: .*another address/);
    expect(update).toBeUndefined();
  });
});
