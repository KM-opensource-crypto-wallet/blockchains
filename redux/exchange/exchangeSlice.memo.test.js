// calculateExchange keeps a provider's swap memo only when it pays out to the
// address the user chose (helper/swapMemo.js), refunds only to the wallet's
// own addresses and the chain it pays from can carry it; an answer without
// calldata needs a valid deposit address.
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
jest.mock('services/logger', () => ({captureError: jest.fn()}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));

import {Buffer} from 'buffer';
import {Address} from '@ton/core';
import {hideAmounts} from 'dok-wallet-blockchain-networks/helper/hideAmounts';
import {
  createExchange,
  getExchangeQuote,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {getChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {
  calculateExchange,
  fetchExchangeQuotes,
} from 'dok-wallet-blockchain-networks/redux/exchange/exchangeSlice';

const OWN = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const OWN_BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const memoFor = (address, refund = '', limit = '0') =>
  Buffer.from(
    `=:ETH.ETH:${address}${refund ? `/${refund}` : ''}:${limit}`,
    'utf8',
  ).toString('hex');
const BTC = {
  chain_name: 'bitcoin',
  symbol: 'BTC',
  decimal: 8,
  address: OWN_BTC,
  deriveAddresses: [{address: 'bc1qchange'}],
};

const run = async (memo, {data, from = BTC, to, exchange = {}} = {}) => {
  createExchange.mockResolvedValue({
    status: 200,
    data: data ?? {amount: '0.01', depositAddress: 'bc1qvault', memo},
  });
  const dispatched = [];
  const getState = () => ({
    exchange: {
      selectedFromAsset: from,
      selectedToAsset: to ?? {
        chain_name: 'ethereum',
        symbol: 'ETH',
        address: OWN,
      },
      selectedFromWallet: {clientId: 'w1'},
      amountFrom: '0.01',
      customOption: 'Wallet',
      ...exchange,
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

  it('compares the minimum of the memo with the amount shown', async () => {
    const order = {amount: '0.01', depositAddress: 'bc1qvault'};
    const low = memoFor(OWN, '', '1/1/0');
    // The amount of the order, else the one of the chosen offer.
    for (const options of [
      {data: {...order, amountTo: '0.3', memo: low}},
      {data: {...order, memo: low}, exchange: {amountTo: '0.3'}},
    ]) {
      const {result, update} = await run(low, options);
      expect(result.payload).toBe(
        'The swap was stopped: it could pay out only 0.00000001 of the 0.3 ETH shown. Choose another provider.',
      );
      expect(update).toBeUndefined();
    }
    const good = memoFor(OWN, '', '29500000');
    const {result, update} = await run(good, {
      data: {...order, amountTo: '0.3', memo: good},
      exchange: {slippage: '3'},
    });
    expect(result.error).toBeUndefined();
    expect(update.hasNoSwapMinimum).toBe(false);
  });

  it('remembers that the memo has no minimum', async () => {
    const {update} = await run(memoFor(OWN));
    expect(update.hasNoSwapMinimum).toBe(true);
  });

  it('stops a swap whose memo asks for another coin', async () => {
    const {result, update} = await run(memoFor(OWN), {
      to: {
        chain_name: 'ethereum',
        symbol: 'USDT',
        address: OWN,
        contractAddress: OTHER,
      },
    });
    expect(result.payload).toBe(
      'The swap was stopped: its memo asks for another coin than USDT. Choose another provider.',
    );
    expect(update).toBeUndefined();
  });

  it('stops a swap whose memo pays out elsewhere', async () => {
    const {result, update} = await run(memoFor(OTHER));
    expect(result.payload).toMatch(/^The swap was stopped: .*another address/);
    expect(update).toBeUndefined();
  });

  it('keeps a refund to one of the wallet’s own addresses only', async () => {
    const own = await run(memoFor(OWN, 'bc1qchange'));
    expect(own.result.error).toBeUndefined();
    const other = await run(memoFor(OWN, 'bc1qother'));
    expect(other.result.payload).toMatch(
      /refund to an address that is not yours/,
    );
    expect(other.update).toBeUndefined();
  });

  it.each([
    ['Litecoin', {chain_name: 'litecoin', symbol: 'LTC'}, {}],
    ['Ethereum', {chain_name: 'ethereum', symbol: 'ETH'}, {}],
    [
      'a calldata route',
      {chain_name: 'solana', symbol: 'SOL'},
      {swapData: {instructions: [{programId: 'x'}]}},
    ],
  ])(
    'stops a memo that a payment from %s would drop',
    async (_, from, extra) => {
      const {result, update} = await run(undefined, {
        from: {...from, address: 'own'},
        data: {amount: '0.01', depositAddress: OTHER, memo: '1234', ...extra},
      });
      expect(result.payload).toMatch(
        /^The swap was stopped: it needs a memo that .* cannot carry/,
      );
      expect(update).toBeUndefined();
    },
  );

  it('keeps a memo on a chain whose payments carry one', async () => {
    getChain.mockReturnValue({isValidAddress: () => true});
    const {result, update} = await run(undefined, {
      from: {chain_name: 'ripple', symbol: 'XRP', address: 'rOwn'},
      data: {amount: '0.01', depositAddress: 'rDeposit', memo: '1234'},
    });
    expect(result.error).toBeUndefined();
    expect(update.memo).toBe('1234');
  });
});

describe('calculateExchange amount', () => {
  const pay = (amount, amountFrom) =>
    run(undefined, {
      data: {amount, depositAddress: 'bc1qvault'},
      exchange: {amountFrom},
    });
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['the same amount', '0.01', '0.01', '0.01'],
    ['the same amount as a number', 0.01, '0.010', '0.01'],
    ['the amount in 8 digits', 0.12345679, '0.123456789012', '0.12345679'],
    ['no amount', undefined, '0.01', '0.01'],
    ['no usable amount', 'abc', '0.01', '0.01'],
  ])('goes on with %s', async (_, amount, typed, expected) => {
    const {result, update} = await pay(amount, typed);
    expect(result.error).toBeUndefined();
    expect(update.amount).toBe(expected);
  });

  it.each([
    ['more', '0.02'],
    ['a little more', 0.01001],
    ['less', '0.005'],
    ['nothing', 0],
  ])('stops when the provider wants %s', async (_, amount) => {
    const {result, update} = await pay(amount, '0.01');
    expect(result.payload).toBe(
      `The swap was stopped: the provider asks for ${amount} BTC instead of 0.01 BTC. Choose another provider or enter that amount.`,
    );
    // An error report keeps the reason, not the amounts.
    expect(hideAmounts(result.payload)).toContain(
      'asks for [AMOUNT] BTC instead of [AMOUNT] BTC.',
    );
    expect(update).toBeUndefined();
  });
});

describe('calculateExchange deposit address', () => {
  const ETH_FROM = {chain_name: 'ethereum', symbol: 'ETH', address: OWN};
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['no answer at all', {}],
    ['no deposit address', {amount: '1'}],
    ['a deposit address that is not an address', {depositAddress: '0x1234'}],
    ['an address of zeros', {depositAddress: `0x${'0'.repeat(40)}`}],
  ])('stops an EVM swap with %s', async (_, data) => {
    const {result, update} = await run(undefined, {from: ETH_FROM, data});
    expect(result.payload).toMatch(
      /^The swap was stopped: the provider did not give a valid address/,
    );
    expect(update).toBeUndefined();
  });

  it('goes on with a valid deposit address or with calldata', async () => {
    const deposit = await run(undefined, {
      from: ETH_FROM,
      data: {amount: '0.01', depositAddress: OTHER.toLowerCase()},
    });
    expect(deposit.update.toAddress).toBe(OTHER.toLowerCase());
    const calldata = await run(undefined, {
      from: ETH_FROM,
      data: {amount: '0.01', swapData: {to: OTHER, data: '0x12aa3caf'}},
    });
    expect(calldata.result.error).toBeUndefined();
  });

  it('checks other chains with their own address check', async () => {
    getChain.mockReturnValue({
      isValidAddress: ({address}) => address === 'TValid',
    });
    const tron = {chain_name: 'tron', symbol: 'TRX', address: 'TOwn'};
    const bad = await run(undefined, {
      from: tron,
      data: {amount: '0.01', depositAddress: 'TInvalid'},
    });
    expect(bad.result.payload).toMatch(/did not give a valid address/);
    expect(getChain).toHaveBeenCalledWith('tron');
    const good = await run(undefined, {
      from: tron,
      data: {amount: '0.01', depositAddress: 'TValid'},
    });
    expect(good.update.toAddress).toBe('TValid');
  });

  // Lightning's address check needs the wallet's SDK session, which a chain
  // made here has not got; its send reads the address itself.
  it('goes on from Lightning with a deposit address, without its session check', async () => {
    const check = jest.fn(() => {
      throw new Error('Lightning wallet is not connected');
    });
    getChain.mockReturnValue({isValidAddress: check});
    const ln = {chain_name: 'bitcoin_lightning', symbol: 'BTC', address: 'Own'};
    const {update} = await run(undefined, {
      from: ln,
      data: {amount: '0.01', depositAddress: 'bc1qdeposit'},
    });
    expect(update.toAddress).toBe('bc1qdeposit');
    expect(check).not.toHaveBeenCalled();
    const empty = await run(undefined, {from: ln, data: {amount: '1'}});
    expect(empty.result.payload).toMatch(/did not give a valid address/);
  });

  // A provider may take SOL at a program address (off the curve), which a
  // SOL payment can reach; only the form of the address is checked.
  it('checks only the form of a Solana deposit address', async () => {
    getChain.mockReturnValue({isValidAddress: () => false});
    const sol = {chain_name: 'solana', symbol: 'SOL', address: 'Own'};
    const programAddress = '6oAXZqiNqmSy5L6LsBcGMkQpC9nA4fqjKZAXKcdotjkR';
    const good = await run(undefined, {
      from: sol,
      data: {amount: '0.01', depositAddress: programAddress},
    });
    expect(good.update.toAddress).toBe(programAddress);
    for (const depositAddress of [
      'not-base58!',
      programAddress.slice(0, 40),
      '1'.repeat(32),
    ]) {
      const bad = await run(undefined, {
        from: sol,
        data: {amount: '0.01', depositAddress},
      });
      expect(bad.result.payload).toMatch(/did not give a valid address/);
    }
  });

  // A token payment needs an account the receiver's key can own, so for a
  // token the chain's own check decides, before the swap is priced.
  it('refuses a program address as the deposit address of a Solana token', async () => {
    getChain.mockReturnValue({isValidAddress: () => false});
    const {result} = await run(undefined, {
      from: {
        chain_name: 'solana',
        symbol: 'USDC',
        type: 'token',
        address: 'Own',
      },
      data: {
        amount: '0.01',
        depositAddress: '6oAXZqiNqmSy5L6LsBcGMkQpC9nA4fqjKZAXKcdotjkR',
      },
    });
    expect(result.payload).toMatch(/did not give a valid address/);
  });

  it('stops with its own message when the address check throws', async () => {
    getChain.mockReturnValue({
      isValidAddress: () => {
        throw new Error('Non-base58 character');
      },
    });
    const tron = {chain_name: 'tron', symbol: 'TRX', address: 'TOwn'};
    const {result} = await run(undefined, {
      from: tron,
      data: {amount: '0.01', depositAddress: 'not-base58'},
    });
    expect(result.payload).toMatch(
      /^The swap was stopped: the provider did not give a valid address/,
    );
  });
});

// A swap into the wallet's own TON account pays out to its non-bounceable
// form, so the payout does not bounce off a wallet that is not deployed yet.
describe('TON payout address', () => {
  const tonAddress = new Address(0, Buffer.alloc(32, 7));
  const TON = {
    chain_name: 'ton',
    symbol: 'TON',
    address: tonAddress.toString(),
  };
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getChain.mockReturnValue({isValidAddress: () => true});
  });
  afterEach(() => jest.restoreAllMocks());

  it('sends the non-bounceable form when quoting and creating the swap', async () => {
    const payout = tonAddress.toString({bounceable: false});
    expect(TON.address).not.toBe(payout);
    await run(undefined, {
      to: TON,
      data: {amount: '0.01', depositAddress: 'bc1qvault'},
    });
    expect(createExchange.mock.lastCall[0].withdrawalAddress).toBe(payout);

    getExchangeQuote.mockResolvedValue({data: []});
    await fetchExchangeQuotes({amount: '1'})(
      () => {},
      () => ({
        exchange: {
          selectedFromAsset: BTC,
          selectedToAsset: TON,
        },
      }),
      undefined,
    );
    expect(getExchangeQuote.mock.lastCall[0].withdrawalAddress).toBe(payout);
  });

  it('keeps a test-network address on the test network', async () => {
    const testOnly = {...TON, address: tonAddress.toString({testOnly: true})};
    await run(undefined, {
      to: testOnly,
      data: {amount: '0.01', depositAddress: 'bc1qvault'},
    });
    expect(createExchange.mock.lastCall[0].withdrawalAddress).toBe(
      tonAddress.toString({bounceable: false, testOnly: true}),
    );
  });

  it('leaves a custom TON address as typed', async () => {
    const custom = new Address(0, Buffer.alloc(32, 9)).toString();
    await run(undefined, {
      to: TON,
      exchange: {customOption: 'Custom', customAddress: custom},
      data: {amount: '0.01', depositAddress: 'bc1qvault'},
    });
    expect(createExchange.mock.lastCall[0].withdrawalAddress).toBe(custom);
  });
});
