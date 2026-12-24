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

const {ApiPromise} = require('@polkadot/api');

const DOT = 10000000000;
const FEE = '0.0009';
const PRIVATE_KEY = 'ab'.repeat(32);

// Balances in DOT by address; an address that is not listed is empty.
const load = ({balances = {sender: 10}, minimum = 0.01} = {}) => {
  const submitExtrinsic = jest.fn(async () => '0xhash');
  ApiPromise.create.mockResolvedValue({
    consts: {balances: {existentialDeposit: String(minimum * DOT)}},
    query: {
      system: {
        account: jest.fn(async address => ({
          data: {free: String((balances[address] ?? 0) * DOT)},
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
});
