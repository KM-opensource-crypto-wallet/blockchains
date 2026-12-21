/**
 * A staking reward claim is signed with the gas limit its fee was worked out
 * with: the estimate already adds the 10 % margin, so the signer must not add
 * it again (the network fee shown would then be lower than the one signed).
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.stakingRewards.test.js
 */

const PRIVATE_KEY =
  '0x0123456789012345678901234567890123456789012345678901234567890123';
const REWARDS = '0x1B0e765F6224C21223AeA2af16c1C46E38885a40';
const COMET = '0xc3d688B66703497DAA19211EEdff47f25384cdc3';
const NODE_ESTIMATE = 100000n;

const broadcast = [];

jest.mock('ethers', () => {
  const actual = jest.requireActual('ethers');
  class JsonRpcProvider {
    constructor(fetchRequest, chainId) {
      this.chainId = BigInt(chainId);
    }
    async getNetwork() {
      return actual.Network.from(this.chainId);
    }
    async getFeeData() {
      return new actual.FeeData(30000000000n, 50000000000n, 1000000000n);
    }
    async estimateGas() {
      return NODE_ESTIMATE;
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
// The provider's own calls are replaced: the estimate gives the node's gas,
// the claim builds the transaction around the overrides it is given.
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {
    getEstimateFeeForClaimRewards: jest.fn(async () => ({
      estimateGas: NODE_ESTIMATE,
      toAddress: REWARDS,
      value: 0n,
    })),
    claimRewards: jest.fn(async ({options}) => ({
      to: REWARDS,
      data: '0x1234',
      ...options,
    })),
  },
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

const {Transaction, Wallet} = jest.requireActual('ethers');
const {
  EVMChain,
} = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');

describe('EVMChain staking reward claim', () => {
  beforeEach(() => {
    broadcast.length = 0;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('signs the gas limit its fee was worked out with', async () => {
    const chain = EVMChain('ethereum');
    const from = new Wallet(PRIVATE_KEY).address;

    const estimate = await chain.getEstimateFeeForStakingRewards({
      fromAddress: from,
      contractAddress: COMET,
      feesType: 'recommended',
      stakingProviderName: 'compound',
      isFetchNonce: true,
    });
    // The node's 100000 plus the 10 % margin.
    expect(estimate.estimateGas).toBe(110000n);

    await chain.stakingRewards({
      from,
      contractAddress: COMET,
      stakingProviderName: 'compound',
      privateKey: PRIVATE_KEY,
      nonce: estimate.nonce,
      estimateGas: estimate.estimateGas,
      gasFee: estimate.gasFee,
      maxPriorityFeePerGas: estimate.maxPriorityFeePerGas,
    });

    expect(broadcast).toHaveLength(1);
    const signed = Transaction.from(broadcast[0]);
    expect(signed.gasLimit).toBe(estimate.estimateGas);
    expect(signed.maxFeePerGas).toBe(estimate.gasFee);
    // What the screen showed as the most it may cost is what was signed.
    expect(signed.gasLimit * signed.maxFeePerGas).toBe(
      estimate.estimateGas * estimate.gasFee,
    );
  });
});
