/**
 * What a rollup (Base, Optimism) charges on top for the bytes of a
 * transaction: part of the fee of a site's transaction or batch, of a batch
 * made in the app, and of a swap. The oracle here asks 1 gwei per byte, so a
 * fee says which bytes were counted.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.l1Fee.test.js
 */
import {
  AbiCoder,
  dataLength,
  Interface,
  JsonRpcProvider,
  Transaction,
} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {computeEvmNetworkFee} from 'dok-wallet-blockchain-networks/helper/evmNetworkFee';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  ...jest.requireActual('dok-wallet-blockchain-networks/config/config'),
  BATCH_TRANSACTION_CONTRACT_ADDRESS: {
    base: '0x03203E5a57f568aca9C83d28a79Af3981BA54434',
  },
  CHAIN_ID: {base: 8453, ethereum: 1},
}));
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

const FROM = '0x1a642f0e3c3af545e7acbd38b07251b3990914f1';
const PRIVATE_KEY = `0x${'01'.repeat(32)}`;
const TO = '0x2222222222222222222222222222222222222222';
const GWEI = 10n ** 9n;
const oracle = new Interface([
  'function getL1Fee(bytes) view returns (uint256)',
]);
const DATA = `0x${'c7'.repeat(500)}`;

describe('the fee a rollup charges for the bytes', () => {
  let priced;
  beforeEach(() => {
    priced = [];
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const node = async (method, params) => {
      switch (method) {
        case 'eth_chainId':
          return '0x2105';
        case 'eth_blockNumber':
          return '0x10';
        case 'eth_getBlockByNumber':
          return {
            number: '0x10',
            hash: `0x${'aa'.repeat(32)}`,
            parentHash: `0x${'bb'.repeat(32)}`,
            timestamp: '0x65000000',
            nonce: '0x0000000000000000',
            difficulty: '0x0',
            gasLimit: '0x1c9c380',
            gasUsed: '0x0',
            miner: TO,
            extraData: '0x',
            baseFeePerGas: '0x3b9aca00',
            transactions: [],
          };
        case 'eth_gasPrice':
          return '0x3b9aca00';
        case 'eth_maxPriorityFeePerGas':
          return '0x5f5e100';
        case 'eth_feeHistory':
          return {
            oldestBlock: '0x1',
            baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'],
            gasUsedRatio: [0.5],
            reward: [['0x5f5e100', '0x5f5e100', '0x5f5e100']],
          };
        case 'eth_estimateGas':
          // The permission of a batch costs gas of its own.
          return params[0].authorizationList ? '0x1e848' : '0x186a0';
        case 'eth_getBalance':
          return '0x38d7ea4c68000';
        case 'eth_getTransactionCount':
          return '0x5';
        case 'eth_call': {
          const [bytes] = oracle.decodeFunctionData('getL1Fee', params[0].data);
          priced.push(Transaction.from(bytes));
          return AbiCoder.defaultAbiCoder().encode(
            ['uint256'],
            [BigInt(dataLength(bytes)) * GWEI],
          );
        }
        default:
          throw new Error(`offline: ${method}`);
      }
    };
    jest.spyOn(JsonRpcProvider.prototype, 'send').mockImplementation(node);
    jest
      .spyOn(JsonRpcProvider.prototype, '_send')
      .mockImplementation(async payload =>
        Promise.all(
          (Array.isArray(payload) ? payload : [payload]).map(
            async ({id, method, params}) => ({
              id,
              result: await node(method, params),
            }),
          ),
        ),
      );
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const siteTx = {from: FROM, to: TO, data: DATA, value: '0x0', chainId: 8453};

  it('is part of the fee of a site transaction', async () => {
    const fee = await EVMChain('base').estimateWalletConnectFee({tx: siteTx});
    expect(priced).toHaveLength(1);
    expect(priced[0].data).toBe(DATA);
    expect(priced[0].signature).not.toBeNull();
    // More than the 500 bytes of the call, with the signature and the rest.
    expect(BigInt(fee.l1FeeWei)).toBeGreaterThan(560n * GWEI);
    const without = computeEvmNetworkFee({tx: siteTx, ...fee, l1FeeWei: '0'});
    const shown = computeEvmNetworkFee({tx: siteTx, ...fee});
    for (const field of ['feeWei', 'maxFeeWei', 'totalWei']) {
      expect(BigInt(shown[field]) - BigInt(without[field])).toBe(
        BigInt(fee.l1FeeWei),
      );
    }
  });

  it('is asked for on rollups only', async () => {
    const fee = await EVMChain('ethereum').estimateWalletConnectFee({
      tx: {...siteTx, chainId: 1},
    });
    expect(fee.l1FeeWei).toBe('0');
    expect(priced).toEqual([]);
  });

  it('can be what the wallet is short of', async () => {
    const fee = await EVMChain('base').estimateWalletConnectFee({tx: siteTx});
    const {maxFeeWei} = computeEvmNetworkFee({tx: siteTx, ...fee});
    const balanceWei = String(BigInt(maxFeeWei) - 1n);
    expect(computeEvmNetworkFee({tx: siteTx, ...fee, balanceWei}).problem).toBe(
      'balance',
    );
  });

  it('is part of the fee of a batch, for a site and in the app', async () => {
    const calls = [
      {to: TO, value: '0x1', data: DATA},
      {to: TO, value: '0x2', data: DATA},
    ];
    const site = await EVMChain('base').estimateWalletConnectBatchFee({
      batch: {from: FROM, chainId: 8453, calls},
    });
    // Both calls and the permission that goes with them.
    expect(BigInt(site.l1FeeWei)).toBeGreaterThan(1200n * GWEI);
    expect(priced[0].to.toLowerCase()).toBe(FROM);
    priced = [];
    const own = {
      calls: calls.map(call => ({...call, value: BigInt(call.value)})),
      privateKey: PRIVATE_KEY,
      existingNonce: 5,
    };
    const fee = await EVMChain('base').getEstimateFeeForBatchTransaction(own);
    expect(priced).toHaveLength(1);
    expect(dataLength(priced[0].data)).toBeGreaterThan(1200);
    const more = await EVMChain('base').getEstimateFeeForBatchTransaction({
      ...own,
      additionalL1FeePercentage: 50,
    });
    expect(Number(more.fee)).toBeGreaterThan(Number(fee.fee));
  });

  it("counts the bytes of a swap's call", async () => {
    await EVMChain('base').getEstimateSwapFee({
      fromAddress: FROM,
      swapData: {to: TO, data: DATA, value: '0x0'},
      existingNonce: 5,
      amount: '1',
      contractAddress: null,
    });
    expect(priced[0].data).toBe(DATA);
  });
});
