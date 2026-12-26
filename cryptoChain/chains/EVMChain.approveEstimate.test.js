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

jest.mock('utils/toast', () => ({showToast: jest.fn()}));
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

// As ethers reports a node that is busy: "missing revert data".
const BUSY = () =>
  new JsonRpcProvider('http://127.0.0.1:9').getRpcError(
    {method: 'eth_estimateGas', params: [{to: TOKEN, data: '0x095ea7b3'}]},
    {id: 1, error: {code: -32005, message: 'rate limit exceeded'}},
  );

const node = estimateError => {
  const proto = JsonRpcProvider.prototype;
  jest.spyOn(proto, 'estimateGas').mockRejectedValue(estimateError);
  jest.spyOn(proto, 'getFeeData').mockResolvedValue({
    gasPrice: 10n * GWEI,
    maxFeePerGas: 10n * GWEI,
    maxPriorityFeePerGas: GWEI,
  });
};

const estimateApprove = (needsReset, chain = 'ethereum') =>
  EVMChain(chain).getEstimateFeForAllowanceApprove({
    from: FROM,
    contractAddress: TOKEN,
    spenderAddress: SPENDER,
    amountInWei: 1000n,
    nonce: 1,
    existingNonce: 1,
    allowance: 0n,
    needsReset,
  });

const estimatePermit2 = (chain = 'ethereum') =>
  EVMChain(chain).getEstimateFeeForPermitApprove({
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
      for (const lost of [TIMEOUT(), BUSY()]) {
        node(lost);
        await expect(estimate()).resolves.toMatchObject({
          estimateGas: FALLBACK_LIMIT,
        });
      }
    },
  );

  it('keeps the fixed gas, for both transactions, for a token that must be reset first', async () => {
    node(REVERT());
    const result = await estimateApprove(true);
    expect(result.estimateGas).toBe(FALLBACK_LIMIT);
    // 2 × 66000 gas × 10 gwei
    expect(result.fee).toBe('0.00132');
  });

  // A rollup adds the cost of its L1 data, which is asked for the whole
  // transaction, the coin it sends included. An approval sends none.
  it.each(['base', 'optimism'])(
    'gives a fee with the L1 part on %s',
    async chain => {
      node(TIMEOUT());
      const call = jest
        .spyOn(JsonRpcProvider.prototype, 'call')
        .mockResolvedValue(`0x${1000n.toString(16).padStart(64, '0')}`);
      for (const [estimate, contract, callData] of [
        [() => estimateApprove(false, chain), TOKEN, '095ea7b3'],
        [() => estimatePermit2(chain), PERMIT2, '87517c45'],
      ]) {
        const result = await estimate();
        expect(result.estimateGas).toBe(FALLBACK_LIMIT);
        expect(result.l1Fees).toBeGreaterThan(0n);
        // Asked for the approval as it is sent: to its contract, with its data.
        const asked = call.mock.calls.at(-1)[0].data;
        expect(asked).toContain(callData);
        expect(asked).toContain(contract.slice(2).toLowerCase());
      }
    },
  );
});
