/**
 * Chains whose nodes have no base fee and no fee history (Viction) are sent
 * as legacy (type 0) transactions with a gasPrice: the chain config's
 * eip_1559_not_supported flag decides it. The signed bytes are checked with
 * the real ethers Wallet.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.legacyFee.test.js
 */

const PRIVATE_KEY =
  '0x0123456789012345678901234567890123456789012345678901234567890123';
const TO = '0x1111111111111111111111111111111111111111';
const GAS_PRICE = 250000000n;

const broadcast = [];

jest.mock('ethers', () => {
  const actual = jest.requireActual('ethers');
  // A node like Viction's: a gas price, but no base fee and no
  // eth_maxPriorityFeePerGas.
  class JsonRpcProvider {
    constructor(fetchRequest, chainId) {
      this.chainId = BigInt(chainId);
    }
    async getNetwork() {
      return actual.Network.from(this.chainId);
    }
    async getFeeData() {
      return new actual.FeeData(250000000n, null, null);
    }
    async estimateGas() {
      return 21000n;
    }
    async getBalance() {
      return 10n ** 18n;
    }
    async getTransactionCount() {
      return 3;
    }
    async send(method) {
      const error = new Error(`the method ${method} does not exist`);
      error.code = -32601;
      throw error;
    }
    async broadcastTransaction(raw) {
      broadcast.push(raw);
      return {hash: actual.Transaction.from(raw).hash};
    }
  }
  return {...actual, JsonRpcProvider};
});
jest.mock('redux/store', () => ({store: {dispatch: jest.fn()}}), {
  virtual: true,
});
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => ''),
  getPremiumRPCUrl: jest.fn(() => ''),
  getFreeRPCUrl: jest.fn(() => ['https://free1.test']),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  getRpcSessionHeaders: jest.fn(async () => null),
  isRpcProxyUrl: jest.fn(() => false),
  refreshSessionForReplay: jest.fn(async () => ''),
}));

const {Transaction} = jest.requireActual('ethers');
const {
  EVMChain,
} = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
const {
  isEip1559NotSupported,
} = require('dok-wallet-blockchain-networks/helper');
const {CHAIN_ID} = require('dok-wallet-blockchain-networks/config/config');

describe('EVMChain legacy fee chains', () => {
  beforeEach(() => {
    broadcast.length = 0;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('marks viction as a chain without EIP-1559', () => {
    expect(isEip1559NotSupported('viction')).toBe(true);
  });

  it('signs a viction payment as a type 0 transaction with a gas price', async () => {
    const chain = EVMChain('viction');
    const from = new (jest.requireActual('ethers').Wallet)(PRIVATE_KEY).address;

    await chain.send({
      to: TO,
      from,
      amount: '0.01',
      privateKey: PRIVATE_KEY,
      feesType: 'recommended',
    });

    expect(broadcast).toHaveLength(1);
    const signed = Transaction.from(broadcast[0]);
    expect(signed.type).toBe(0);
    expect(signed.gasPrice).toBe(GAS_PRICE);
    expect(signed.maxFeePerGas).toBeNull();
    expect(signed.maxPriorityFeePerGas).toBeNull();
    expect(signed.chainId).toBe(BigInt(CHAIN_ID.viction));
    expect(signed.to).toBe(TO);
    expect(signed.from).toBe(from);
  });
});
