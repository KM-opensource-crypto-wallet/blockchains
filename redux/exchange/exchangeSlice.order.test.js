/**
 * What a swap order keeps for the confirm screen and for signing: where its
 * coins must arrive, an own receiver of the user, and the largest amount MAX
 * fills in.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/exchange/exchangeSlice.order.test.js
 */
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  createExchange: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice',
  () => ({
    calculateEstimateFee: payload => ({type: 'test/estimate', payload}),
    updateCurrentTransferData: payload => ({type: 'test/update', payload}),
    getFeeSettings: jest.fn(() => ({feesType: 'fast'})),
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
jest.mock('services/logger', () => ({captureError: jest.fn()}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

import {getOrderForm} from 'dok-wallet-blockchain-networks/helper/orderFunds';
import {createExchange} from 'dok-wallet-blockchain-networks/service/dokApi';
import {getChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getNativeCoin} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {showToast} from 'utils/toast';
import {
  calculateExchange,
  checkSwapOrder,
  fetchSwapMaxAmount,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';

const OWN = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const ROUTER = '0x3333333333333333333333333333333333333333';
const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const ETH = {
  _id: 'eth',
  type: 'coin',
  chain_name: 'ethereum',
  symbol: 'ETH',
  address: OWN,
  decimal: 18,
  totalAmount: '1',
};
const TETHER = {
  ...ETH,
  _id: 'usdt',
  type: 'token',
  symbol: 'USDT',
  decimal: 6,
  contractAddress: USDT,
};
const CALL = {to: ROUTER, data: '0x12aa3caf', value: '10000000000000000'};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  getChain.mockReturnValue({isValidAddress: () => true});
});
afterEach(() => jest.restoreAllMocks());

describe('the order', () => {
  const order = async ({
    data = {amount: '0.01', amountTo: '20', swapData: CALL},
    to = TETHER,
    exchange,
  } = {}) => {
    createExchange.mockResolvedValue({status: 200, data});
    const dispatched = [];
    const {payload} = await calculateExchange()(
      action => dispatched.push(action),
      () => ({
        exchange: {
          selectedFromAsset: ETH,
          selectedToAsset: to,
          selectedFromWallet: {clientId: 'w1'},
          amountFrom: '0.01',
          customOption: 'Wallet',
          slippage: '1.5',
          ...exchange,
        },
      }),
      undefined,
    );
    return {
      error: payload,
      kept: dispatched.find(({type}) => type === 'test/update')?.payload,
    };
  };

  it('keeps what must arrive of a swap within one network', async () => {
    const {kept} = await order();
    expect(kept.isOrder).toBe(true);
    expect(kept.payoutReceiver).toBeNull();
    expect(kept.swapPayout).toEqual({
      address: OWN,
      symbol: 'USDT',
      amount: '20',
      slippage: 1.5,
      contractAddress: USDT,
      decimal: 6,
    });
  });

  it('takes the amount of the offer when the order names none', async () => {
    for (const amountTo of [undefined, '0', '']) {
      const {kept} = await order({
        data: {amount: '0.01', amountTo, swapData: CALL},
        exchange: {amountTo: '20'},
      });
      expect(kept.swapPayout.amount).toBe('20');
    }
  });

  // Only Relay on Tron pays out in a transaction of its own.
  it('keeps what must arrive whatever type an EVM order names', async () => {
    const {kept} = await order({
      data: {
        amount: '0.01',
        amountTo: '20',
        swapData: {...CALL, type: 'TriggerSmartContract'},
      },
    });
    expect(kept.swapPayout).toMatchObject({address: OWN, amount: '20'});
  });

  it('keeps the form it was made from', async () => {
    const {kept} = await order({exchange: {amountTo: '20'}});
    expect(kept.orderForm).toBeTruthy();
  });

  it('keeps the address the user chose', async () => {
    const {kept} = await order({
      exchange: {customOption: 'Custom', customAddress: OTHER},
    });
    expect(kept.swapPayout.address).toBe(OTHER);
    expect(kept.payoutReceiver).toEqual({
      chain_name: 'ethereum',
      address: OTHER,
    });
  });

  // Those coins arrive later, with a transaction of the provider.
  it.each([
    ['a swap to another network', {to: {...TETHER, chain_name: 'base'}}],
    [
      'a deposit',
      {data: {amount: '0.01', amountTo: '20', depositAddress: OTHER}},
    ],
    [
      'the call Relay gives for Tron',
      {
        data: {
          amount: '0.01',
          amountTo: '20',
          swapData: {type: 'TriggerSmartContract', parameter: {}},
        },
        to: {...TETHER, chain_name: 'tron'},
        exchange: {
          selectedFromAsset: {...ETH, chain_name: 'tron', symbol: 'TRX'},
        },
      },
    ],
    [
      'Bridgers',
      {exchange: {selectedExchangeChain: {providerName: 'bridgers'}}},
    ],
  ])('keeps nothing to check for %s', async (_, options) => {
    const {kept} = await order(options);
    expect(kept.swapPayout).toBeNull();
  });

  // Some chains ask their server: a promise is not a yes.
  it('waits for the address check of the receiving network', async () => {
    const custom = {customOption: 'Custom', customAddress: OTHER};
    getChain.mockReturnValue({
      isValidAddress: async () => false,
      isValidName: async () => null,
    });
    const refused = await order({exchange: custom});
    expect(refused.kept).toBeUndefined();
    expect(refused.error).toBe('Invalid Custom Address');
    getChain.mockReturnValue({isValidAddress: async () => true});
    expect((await order({exchange: custom})).kept).toBeDefined();
  });
});

describe('the order before its confirm page opens', () => {
  const exchange = {
    selectedFromAsset: TETHER,
    selectedToAsset: ETH,
    selectedFromWallet: {clientId: 'w1'},
    amountFrom: '1000',
    amountTo: '0.5',
  };
  const check = transferData =>
    checkSwapOrder()(jest.fn(), () => ({
      exchange,
      currentTransfer: {transferData},
    }));
  beforeEach(() => showToast.mockClear());

  it('is still the one of the swap', () => {
    expect(check({orderForm: getOrderForm(exchange)})).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('was replaced by another payment while the approval waited', () => {
    expect(check({toAddress: OTHER, currentCoin: TETHER, amount: '5'})).toBe(
      false,
    );
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({title: 'Swap not opened'}),
    );
  });
});

describe('the largest amount', () => {
  let state;
  const ask = () =>
    fetchSwapMaxAmount()(
      () => {},
      () => state,
      undefined,
    ).then(({payload}) => payload);
  beforeEach(() => {
    state = {
      currentTransfer: {transferData: {}},
      wallets: {allWallets: [], currentWalletClientId: 'w1'},
      exchange: {
        selectedFromAsset: ETH,
        selectedFromWallet: {clientId: 'w1'},
        amountFrom: '0.2',
      },
    };
  });
  const answers = getEstimateFee =>
    getNativeCoin.mockResolvedValue({getEstimateFee});

  it('keeps the fee back, with the fee settings of the user', async () => {
    const getEstimateFee = jest.fn(async () => ({fee: '0.0001'}));
    answers(getEstimateFee);
    await expect(ask()).resolves.toBe('0.9975');
    expect(getEstimateFee).toHaveBeenCalledWith({
      feesType: 'fast',
      fromAddress: OWN,
      toAddress: OWN,
      amount: '1',
      sendsAll: true,
    });
  });

  // Some coins cannot be sent (CashTokens on Bitcoin Cash).
  it('offers no more than the network can spend', async () => {
    answers(async () => ({fee: '0.0001', spendableBalance: '0.3'}));
    await expect(ask()).resolves.toBe('0.2975');
  });

  // Tron takes no payment to the own address, and without a fee MAX would be
  // everything.
  it('asks Tron for the fee of a payment to another address', async () => {
    const getEstimateFee = jest.fn(async () => ({fee: '0.3'}));
    answers(getEstimateFee);
    state.exchange.selectedFromAsset = {
      ...ETH,
      chain_name: 'tron',
      symbol: 'TRX',
      decimal: 6,
      totalAmount: '50',
      address: 'TOwn',
    };
    await expect(ask()).resolves.toBe('48.54');
    expect(getEstimateFee.mock.calls[0][0]).toMatchObject({
      fromAddress: 'TOwn',
      toAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    });
  });

  it('asks no fee for a token', async () => {
    getNativeCoin.mockClear();
    state.exchange.selectedFromAsset = {...TETHER, totalAmount: '7.5'};
    await expect(ask()).resolves.toBe('7.5');
    expect(getNativeCoin).not.toHaveBeenCalled();
  });

  it('is everything when the fee cannot be had', async () => {
    answers(async () => {
      throw new Error('no answer');
    });
    await expect(ask()).resolves.toBe('1');
    jest.useFakeTimers();
    answers(() => new Promise(() => {}));
    const waiting = ask();
    await jest.advanceTimersByTimeAsync(6000);
    await expect(waiting).resolves.toBe('1');
    jest.useRealTimers();
  });

  it.each([
    ['the coin', {selectedFromAsset: {...ETH, _id: 'bnb'}}],
    ['the address', {selectedFromAsset: {...ETH, address: OTHER}}],
    ['the amount', {amountFrom: '0.3'}],
  ])('is nothing once the user changed %s', async (_, change) => {
    answers(async () => {
      state = {...state, exchange: {...state.exchange, ...change}};
      return {fee: '0.0001'};
    });
    await expect(ask()).resolves.toBeNull();
  });
});
