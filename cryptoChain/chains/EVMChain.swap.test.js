/**
 * EVMChain swap and its fee estimate check the provider's transaction
 * (helper/swapTxGuard) before anything is estimated or signed.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.swap.test.js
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

const WALLET = '0x1111111111111111111111111111111111111111';
// Calls the wallet's own account: with a delegated account that runs
// whatever calls the data lists.
const selfCall = {to: WALLET, data: '0x3593564c', value: '0x0'};

describe('EVMChain swap checks', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('refuses to sign a swap that calls the wallet’s own account', async () => {
    await expect(
      EVMChain('ethereum').swap({
        swapData: selfCall,
        from: WALLET,
        amount: '1',
        privateKey: `0x${'01'.repeat(32)}`,
      }),
    ).rejects.toThrow(/The swap was stopped: it calls your own account/);
  });

  // eth_simulateV1 answer: one call whose traced transfers are these logs.
  const SHARES = '0x5555555555555555555555555555555555555555';
  const NATIVE_LOG = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const TRANSFER_TOPIC =
    '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const topicOf = address => `0x${address.slice(2).padStart(64, '0')}`;
  const transferLog = (contract, units) => ({
    address: contract,
    topics: [TRANSFER_TOPIC, topicOf(WALLET), topicOf(`0x${'9'.repeat(40)}`)],
    data: `0x${BigInt(units).toString(16).padStart(64, '0')}`,
  });
  const coinSwap = {
    to: '0x2222222222222222222222222222222222222222',
    data: '0x12aa3caf',
    value: '1000000000000000000',
  };
  const rpc = simulate => {
    const send = jest
      .spyOn(JsonRpcProvider.prototype, 'send')
      .mockImplementation(async method => {
        if (method === 'eth_simulateV1') {
          return simulate();
        }
        throw new Error(`offline: ${method}`);
      });
    return send;
  };
  const swapCoin = () =>
    EVMChain('ethereum').swap({
      swapData: coinSwap,
      from: WALLET,
      amount: '1',
      privateKey: `0x${'01'.repeat(32)}`,
    });

  it('refuses to sign a swap the nodes show taking another token', async () => {
    const send = rpc(() => [
      {
        calls: [
          {
            status: '0x1',
            logs: [
              transferLog(NATIVE_LOG, 10n ** 18n),
              transferLog(SHARES, 5000),
            ],
          },
        ],
      },
    ]);
    await expect(swapCoin()).rejects.toThrow(
      /The swap was stopped: .*other than the one shown/,
    );
    expect(send).toHaveBeenCalledWith('eth_simulateV1', [
      expect.objectContaining({
        blockStateCalls: [
          {
            calls: [
              {
                from: WALLET,
                to: coinSwap.to,
                data: coinSwap.data,
                value: '0xde0b6b3a7640000',
              },
            ],
          },
        ],
      }),
      'latest',
    ]);
    expect(send).not.toHaveBeenCalledWith('eth_estimateGas', expect.anything());
  });

  it('asks the next node when an answer has no result for the call', async () => {
    const {
      getFreeRPCUrl,
    } = require('dok-wallet-blockchain-networks/rpcUrls/rpcUrls');
    getFreeRPCUrl.mockReturnValueOnce(['http://127.0.0.1:10']);
    const answers = [
      [{calls: []}],
      [{calls: [{status: '0x1', logs: [transferLog(SHARES, 5000)]}]}],
    ];
    const send = rpc(() => answers.shift());
    await expect(swapCoin()).rejects.toThrow(
      /The swap was stopped: .*other than the one shown/,
    );
    expect(
      send.mock.calls.filter(([method]) => method === 'eth_simulateV1'),
    ).toHaveLength(2);
  });

  it.each([
    [
      'moves only the coin shown',
      () => [
        {calls: [{status: '0x1', logs: [transferLog(NATIVE_LOG, 10n ** 18n)]}]},
      ],
    ],
    [
      'cannot be simulated',
      () => {
        throw Object.assign(new Error('no method'), {
          error: {
            code: -32601,
            message: 'the method eth_simulateV1 does not exist',
          },
        });
      },
    ],
  ])('goes on with a swap that %s', async (_, simulate) => {
    const send = rpc(simulate);
    const error = await swapCoin().catch(e => e);
    expect(String(error?.message)).not.toMatch(/The swap was stopped/);
    expect(send).toHaveBeenCalledWith('eth_estimateGas', expect.anything());
  });

  it('goes on when the nodes do not answer within 8 s', async () => {
    jest.useFakeTimers();
    try {
      const send = rpc(() => new Promise(() => {}));
      const result = swapCoin().catch(e => e);
      await jest.advanceTimersByTimeAsync(8000);
      expect(String((await result)?.message)).not.toMatch(/swap was stopped/);
      expect(send).toHaveBeenCalledWith('eth_estimateGas', expect.anything());
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses to price it, so the screen says why before Confirm', async () => {
    await expect(
      EVMChain('ethereum').getEstimateSwapFee({
        swapData: selfCall,
        fromAddress: WALLET,
        amount: '1',
      }),
    ).rejects.toThrow(/The swap was stopped: it calls your own account/);
  });
});
