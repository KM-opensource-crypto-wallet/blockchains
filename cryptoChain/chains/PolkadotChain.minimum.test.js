/**
 * The least a Polkadot account can hold, for the receiver and for what the
 * sender keeps. The value comes from the node.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain.minimum.test.js
 */

jest.mock('@polkadot/api', () => ({
  ApiPromise: {create: jest.fn()},
  WsProvider: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/rpcUrls/polkadotHttpProvider',
  () => ({PolkadotHttpProvider: jest.fn()}),
);
jest.mock('@polkadot/keyring', () => ({
  Keyring: jest.fn(() => ({addFromSeed: jest.fn(() => ({}))})),
}));
jest.mock('@polkadot/util', () => ({
  isHex: jest.fn(),
  u8aToHex: jest.fn(),
  u8aToU8a: jest.fn(),
  u8aWrapBytes: jest.fn(),
}));
jest.mock('@polkadot/util-crypto', () => ({
  decodeAddress: jest.fn(),
  encodeAddress: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const BigNumber = require('bignumber.js');
  return {
    convertToSmallAmount: (value, decimals) =>
      new BigNumber(value).shiftedBy(decimals).toFixed(0),
    parseBalance: (value, decimals) =>
      new BigNumber(value).shiftedBy(-decimals).toFixed(),
    getExplorerTxUrl: jest.fn(),
  };
});
jest.mock('dok-wallet-blockchain-networks/service/PolkadotScan', () => ({
  PolkadotScan: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'https://api.test/rpc/polkadot'),
  getFreeRPCUrl: jest.fn(() => ['https://free1.test']),
}));

const {
  hideAmounts,
} = require('dok-wallet-blockchain-networks/helper/hideAmounts');
const {ApiPromise} = require('@polkadot/api');

const DOT = 10000000000;
const FEE = '0.0009';
const PRIVATE_KEY = 'ab'.repeat(32);

// Balances in DOT by address; an address that is not listed is empty. `sender`
// is what else the node says about the sender's account.
const load = ({
  balances = {sender: 10},
  minimum = 0.01,
  sender: {consumers = 0, providers = 1, frozen = 0, reserved = 0} = {},
} = {}) => {
  const submitExtrinsic = jest.fn(async () => '0xhash');
  ApiPromise.create.mockResolvedValue({
    consts: {balances: {existentialDeposit: String(minimum * DOT)}},
    query: {
      system: {
        account: jest.fn(async address => ({
          ...(address === 'sender' && {consumers, providers}),
          data: {
            free: String((balances[address] ?? 0) * DOT),
            ...(address === 'sender' && {
              frozen: String(frozen * DOT),
              reserved: String(reserved * DOT),
            }),
          },
        })),
      },
    },
    tx: {
      balances: {
        transferAllowDeath: jest.fn(() => ({
          paymentInfo: async () => ({partialFee: String(FEE * DOT)}),
          signAsync: async () => ({}),
        })),
      },
    },
    rpc: {author: {submitExtrinsic}},
    disconnect: jest.fn(async () => undefined),
  });
  let PolkadotChain;
  jest.isolateModules(() => {
    ({
      PolkadotChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain'));
  });
  const chain = PolkadotChain();
  return {
    submitExtrinsic,
    keptBack: () => chain.getMinimumBalance({address: 'sender'}),
    staked: () => chain.getStakingBalance({address: 'sender'}),
    estimate: (amount, options) =>
      chain.getEstimateFee({
        toAddress: 'receiver',
        fromAddress: 'sender',
        amount,
        ...options,
      }),
    send: (amount, options) =>
      chain.send({
        to: 'receiver',
        from: 'sender',
        amount,
        privateKey: PRIVATE_KEY,
        transactionFee: FEE,
        ...options,
      }),
  };
};

// Staked DOT leaves the free balance; the network reserves it.
describe('PolkadotChain staked balance', () => {
  it.each([
    ['nothing staked', {}, '0'],
    ['12.5 DOT staked', {reserved: 12.5, frozen: 12.5}, '125000000000'],
  ])('%s', async (_, sender, expected) => {
    await expect(load({sender}).staked()).resolves.toEqual({
      stakingBalance: expected,
    });
  });

  it('is an error when nobody answers', async () => {
    const {staked} = load();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    ApiPromise.create.mockRejectedValue(new Error('offline'));
    await expect(staked()).rejects.toThrow('offline');
    console.log.mockRestore();
  });
});

describe('PolkadotChain minimum balance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  describe('the receiver', () => {
    it('can be new and get less than 1 DOT', async () => {
      const {estimate, send} = load();
      await expect(estimate('0.5')).resolves.toMatchObject({fee: FEE});
      await expect(send('0.5')).resolves.toBe('0xhash');
    });

    it('must get the minimum when it is new', async () => {
      const {estimate, send, submitExtrinsic} = load();
      await expect(estimate('0.009')).rejects.toThrow(
        'polkadot_receiver_should_1_dot',
      );
      await expect(send('0.009')).rejects.toThrow(
        'polkadot_receiver_should_1_dot',
      );
      expect(submitExtrinsic).not.toHaveBeenCalled();
    });

    it('can get any amount when it holds DOT', async () => {
      const {send} = load({balances: {sender: 10, receiver: 1}});
      await expect(send('0.009')).resolves.toBe('0xhash');
    });
  });

  describe('what the sender keeps', () => {
    it('may be less than 1 DOT', async () => {
      const {estimate, send} = load();
      await expect(estimate('9.5')).resolves.toMatchObject({fee: FEE});
      await expect(send('9.5')).resolves.toBe('0xhash');
    });

    it('is refused below the minimum, with nothing signed or sent', async () => {
      const {estimate, send, submitExtrinsic} = load();
      // "The ...": the Transfer screen shows it.
      await expect(estimate('9.995')).rejects.toThrow(/^The .*0\.01 DOT/);
      await expect(send('9.995')).rejects.toMatchObject({
        message: expect.stringMatching(/^The .*0\.01 DOT/),
        userTitle: 'Transaction not sent',
      });
      expect(submitExtrinsic).not.toHaveBeenCalled();
      // Not an error of the node: no other one is asked.
      expect(ApiPromise.create).toHaveBeenCalledTimes(1);
    });

    it('follows the minimum of the network', async () => {
      const {estimate} = load({minimum: 1});
      await expect(estimate('9.5')).rejects.toThrow(/^The .*1 DOT/);
    });

    it('does not matter when everything is sent', async () => {
      const {estimate, send} = load();
      await expect(estimate('10')).resolves.toMatchObject({fee: FEE});
      await expect(send('9.9991')).resolves.toBe('0xhash');
    });

    // A deposit that arrived since the balance was read, after Max.
    it('is not refused for Max', async () => {
      const {estimate, send} = load({balances: {sender: 10.005}});
      await expect(estimate('10', {sendsAll: true})).resolves.toMatchObject({
        fee: FEE,
      });
      await expect(send('9.9991', {isMax: true})).resolves.toBe('0xhash');
    });
  });

  // DOT that is staked or locked is part of the balance and cannot be sent.
  describe('locked DOT', () => {
    // Staked DOT is reserved on Asset Hub, and the network keeps the minimum
    // of the rest. That part stays, so nothing is lost.
    it('does not stop a payment of all that can be sent', async () => {
      const {estimate, send} = load({
        balances: {sender: 10},
        sender: {reserved: 100, consumers: 1},
      });
      await expect(estimate('9.99')).resolves.toMatchObject({
        fee: FEE,
        spendableBalance: '9.99',
      });
      await expect(estimate('9.9895')).resolves.toMatchObject({fee: FEE});
      await expect(send('9.9891')).resolves.toBe('0xhash');
    });

    it.each([
      ['nothing is locked', {}, '0', '10'],
      ['a part is locked', {frozen: 4}, '4', '6'],
      [
        'the locked part is reserved already',
        {frozen: 4, reserved: 4},
        '0',
        '10',
      ],
      ['a part of the lock is reserved', {frozen: 4, reserved: 1}, '3', '7'],
      ['all is locked', {frozen: 25}, '10', '0'],
      ['the network needs the account', {consumers: 1}, '0.01', '9.99'],
      ['it does not need it alone', {consumers: 1, providers: 2}, '0', '10'],
      ['both', {consumers: 1, frozen: 4}, '4', '6'],
    ])('when %s', async (_, sender, kept, spendable) => {
      const {estimate, keptBack} = load({sender});
      await expect(keptBack()).resolves.toBe(kept);
      await expect(estimate('0.5')).resolves.toMatchObject({
        minimumBalance: kept,
        spendableBalance: spendable,
      });
    });

    it('is not sent: nothing is signed', async () => {
      const {send, submitExtrinsic} = load({sender: {frozen: 4}});
      for (const options of [{}, {isMax: true}]) {
        await expect(send('6', options)).rejects.toMatchObject({
          userTitle: 'Transaction not sent',
          message: expect.stringMatching(/^The .* 6 DOT .* 4 DOT is staked/),
        });
        // An error report keeps the reason, not the amounts.
        await expect(
          send('6', options).catch(e => hideAmounts(e.message)),
        ).resolves.toMatch(
          /^The payment and its fee \D* is staked or locked \D*$/,
        );
      }
      expect(submitExtrinsic).not.toHaveBeenCalled();
    });

    it('does not stop a payment of the rest', async () => {
      const {send} = load({sender: {frozen: 4}});
      await expect(send('5.9991', {isMax: true})).resolves.toBe('0xhash');
      await expect(send('5.998')).resolves.toBe('0xhash');
    });

    it('is not known when no node answers', async () => {
      const {keptBack} = load();
      ApiPromise.create.mockRejectedValue(new Error('offline'));
      await expect(keptBack()).rejects.toThrow('offline');
    });
  });
});
