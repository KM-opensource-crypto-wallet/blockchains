/**
 * Approval fee estimates (token approve and Permit2): an approval the node
 * says would revert gets no fee, so it cannot be signed and burn its fee.
 * A token that must be reset to zero first, and a lost answer, keep the
 * fixed gas amount.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.approveEstimate.test.js
 */
import {JsonRpcProvider} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

jest.mock('utils/toast', () => ({showToast: jest.fn()}), {virtual: true});
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'http://127.0.0.1:9'),
  getFreeRPCUrl: jest.fn(() => []),
}));

const FROM = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x3333333333333333333333333333333333333333';
const SPENDER = '0x4444444444444444444444444444444444444444';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const GWEI = 10n ** 9n;

const REVERT = () =>
  Object.assign(new Error('execution reverted'), {code: 'CALL_EXCEPTION'});
const TIMEOUT = () => Object.assign(new Error('timeout'), {code: 'TIMEOUT'});

const node = estimateError => {
  const proto = JsonRpcProvider.prototype;
  jest.spyOn(proto, 'estimateGas').mockRejectedValue(estimateError);
  jest.spyOn(proto, 'getFeeData').mockResolvedValue({
    gasPrice: 10n * GWEI,
    maxFeePerGas: 10n * GWEI,
    maxPriorityFeePerGas: GWEI,
  });
};

const estimateApprove = needsReset =>
  EVMChain('ethereum').getEstimateFeForAllowanceApprove({
    from: FROM,
    contractAddress: TOKEN,
    spenderAddress: SPENDER,
    amountInWei: 1000n,
    nonce: 1,
    existingNonce: 1,
    allowance: 0n,
    needsReset,
  });

const estimatePermit2 = () =>
  EVMChain('ethereum').getEstimateFeeForPermitApprove({
    from: FROM,
    contractAddress: TOKEN,
    spenderAddress: PERMIT2,
    swapTo: SPENDER,
    amountInWei: 1000n,
    nonce: 1,
    existingNonce: 1,
    permit2Amount: 0n,
  });

// The fixed 60000 gas plus the 10 % margin every approval estimate adds.
const FALLBACK_LIMIT = 66000n;

describe('EVMChain approval estimates', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['a token approval', () => estimateApprove(false)],
    ['a Permit2 approval', estimatePermit2],
  ])('gives no fee for %s that would revert', async (_, estimate) => {
    node(REVERT());
    await expect(estimate()).rejects.toThrow(/would fail on the network/);
  });

  it.each([
    ['a token approval', () => estimateApprove(false)],
    ['a Permit2 approval', estimatePermit2],
  ])(
    'keeps the fixed gas for %s when the answer was lost',
    async (_, estimate) => {
      node(TIMEOUT());
      await expect(estimate()).resolves.toMatchObject({
        estimateGas: FALLBACK_LIMIT,
      });
    },
  );

  it('keeps the fixed gas, for both transactions, for a token that must be reset first', async () => {
    node(REVERT());
    const result = await estimateApprove(true);
    expect(result.estimateGas).toBe(FALLBACK_LIMIT);
    // 2 × 66000 gas × 10 gwei
    expect(result.fee).toBe('0.00132');
  });
});
