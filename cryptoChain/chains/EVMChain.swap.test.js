/**
 * EVMChain swap and its fee estimate check the provider's transaction
 * (helper/swapTxGuard) before anything is estimated or signed.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.swap.test.js
 */
import {JsonRpcProvider, Transaction, Wallet} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {
  getFreeRPCUrl,
  getPremiumRPCUrl,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';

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
  // The node's latest block: its base fee and prevRandao (mixHash).
  const LATEST_BLOCK = {
    number: '0x10',
    baseFeePerGas: '0x2104f294',
    mixHash: `0x${'ab'.repeat(32)}`,
  };
  // The gas estimate (200,000) the signed gas limit is worked out from.
  const rpc = simulate => {
    const send = jest
      .spyOn(JsonRpcProvider.prototype, 'send')
      .mockImplementation(async (method, params) => {
        if (method === 'eth_simulateV1') {
          return simulate(params);
        }
        if (method === 'eth_estimateGas') {
          return '0x30d40';
        }
        if (method === 'eth_getBlockByNumber') {
          return LATEST_BLOCK;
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
      gasFee: 30000000000n,
      maxPriorityFeePerGas: 1000000000n,
      nonce: 1,
    });
  const takesAnotherToken = () => [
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
  ];
  const takesOnlyTheCoin = () => [
    {calls: [{status: '0x1', logs: [transferLog(NATIVE_LOG, 10n ** 18n)]}]},
  ];
  const simulated = send =>
    send.mock.calls
      .filter(([method]) => method === 'eth_simulateV1')
      .map(([, [params]]) => params);
  const swapCall = {
    from: WALLET,
    to: coinSwap.to,
    data: coinSwap.data,
    value: '0xde0b6b3a7640000',
  };

  it('refuses to sign a swap the nodes show taking another token', async () => {
    const send = rpc(takesAnotherToken);
    await expect(swapCoin()).rejects.toThrow(
      /The swap was stopped: .*other than the one shown/,
    );
    expect(send).not.toHaveBeenCalledWith(
      'eth_sendRawTransaction',
      expect.anything(),
    );
  });

  it('runs the swap like the transaction it signs, in a block like the latest', async () => {
    const send = rpc(takesAnotherToken);
    await expect(swapCoin()).rejects.toThrow(/The swap was stopped/);
    expect(simulated(send)).toEqual([
      {
        blockStateCalls: [
          {
            blockOverrides: {
              baseFeePerGas: LATEST_BLOCK.baseFeePerGas,
              prevRandao: LATEST_BLOCK.mixHash,
            },
            calls: [
              {
                ...swapCall,
                // 1.4 x the estimate, and the fees that are signed.
                gas: '0x445c0',
                maxFeePerGas: '0x6fc23ac00',
                maxPriorityFeePerGas: '0x3b9aca00',
              },
            ],
          },
        ],
        traceTransfers: true,
        validation: false,
      },
    ]);
  });

  it('runs it the plain way on a node that refuses the block settings', async () => {
    const send = rpc(params => {
      if (params[0].blockStateCalls[0].blockOverrides) {
        throw Object.assign(new Error('invalid params'), {
          error: {code: -32602, message: 'unknown field blockOverrides'},
        });
      }
      return takesAnotherToken();
    });
    await expect(swapCoin()).rejects.toThrow(
      /The swap was stopped: .*other than the one shown/,
    );
    expect(simulated(send)[1]).toEqual({
      blockStateCalls: [{calls: [swapCall]}],
      traceTransfers: true,
      validation: false,
    });
  });

  it('asks the next node when an answer has no result for the call', async () => {
    const {
      getFreeRPCUrl,
    } = require('dok-wallet-blockchain-networks/rpcUrls/rpcUrls');
    getFreeRPCUrl.mockReturnValueOnce(['http://127.0.0.1:10']);
    // The first node answers both its runs without a result.
    const answers = [
      [{calls: []}],
      [{calls: []}],
      [{calls: [{status: '0x1', logs: [transferLog(SHARES, 5000)]}]}],
    ];
    const send = rpc(() => answers.shift());
    await expect(swapCoin()).rejects.toThrow(
      /The swap was stopped: .*other than the one shown/,
    );
    expect(simulated(send)).toHaveLength(3);
  });

  it('refuses to sign a swap whose run cannot be read', async () => {
    const batchLog = {
      address: SHARES,
      topics: [
        '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
        topicOf(WALLET),
        topicOf(WALLET),
        topicOf(`0x${'9'.repeat(40)}`),
      ],
      data: '0xff',
    };
    rpc(() => [{calls: [{status: '0x1', logs: [batchLog]}]}]);
    await expect(swapCoin()).rejects.toThrow(
      /The swap was stopped: the simulation of it could not be read/,
    );
  });

  // A node has 3 s for itself, then the next one is asked too.
  describe('when the first node is slow', () => {
    const FIRST = 'http://127.0.0.1:11';
    const SECOND = 'http://127.0.0.1:12';
    const THIRD = 'http://127.0.0.1:13';
    const takesOnlyTheCoin = () => [
      {calls: [{status: '0x1', logs: [transferLog(NATIVE_LOG, 10n ** 18n)]}]},
    ];
    const after = (ms, answer) =>
      new Promise(resolve => setTimeout(() => resolve(answer()), ms));
    // What each node answers to eth_simulateV1, by its address.
    const swapWith = answers => {
      getPremiumRPCUrl.mockReturnValue(FIRST);
      getFreeRPCUrl.mockReturnValue([SECOND, THIRD]);
      const asked = [];
      jest
        .spyOn(JsonRpcProvider.prototype, 'send')
        .mockImplementation(async function (method) {
          const {url} = this._getConnection();
          if (method === 'eth_simulateV1') {
            asked.push(url);
            return answers[url]();
          }
          if (method === 'eth_estimateGas') {
            return '0x30d40';
          }
          throw new Error(`offline: ${method}`);
        });
      const result = {asked, message: null};
      swapCoin().catch(e => {
        result.message = e.message;
      });
      return result;
    };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
      jest.useRealTimers();
      getPremiumRPCUrl.mockReturnValue('http://127.0.0.1:9');
      getFreeRPCUrl.mockReturnValue([]);
    });

    it('its answer still decides, not the one of a faster node', async () => {
      const result = swapWith({
        [FIRST]: () => after(5000, takesAnotherToken),
        [SECOND]: () => after(100, takesOnlyTheCoin),
        [THIRD]: () => after(100, takesOnlyTheCoin),
      });
      await jest.advanceTimersByTimeAsync(6000);
      expect(result.message).toMatch(/swap was stopped: .*other than/);
      // One good answer in hand: no other node gets to see the swap.
      expect(new Set(result.asked)).toEqual(new Set([FIRST, SECOND]));
    });

    // A node that is behind may not know the approval yet: its run fails.
    it('a good run of the next node counts once its own run failed', async () => {
      const result = swapWith({
        [FIRST]: () =>
          after(5000, () => [{calls: [{status: '0x0', logs: []}]}]),
        [SECOND]: () => after(100, takesAnotherToken),
        [THIRD]: () => after(100, takesOnlyTheCoin),
      });
      await jest.advanceTimersByTimeAsync(6000);
      expect(result.message).toMatch(/swap was stopped: .*other than/);
    });

    const failedRun = () => [{calls: [{status: '0x0', logs: []}]}];

    // The failed run shows nothing, the node asked meanwhile still may.
    it('its failed run waits for the node that was already asked', async () => {
      const result = swapWith({
        [FIRST]: () => after(4000, failedRun),
        [SECOND]: () => after(2000, takesAnotherToken),
        [THIRD]: () => after(100, takesOnlyTheCoin),
      });
      await jest.advanceTimersByTimeAsync(4500);
      expect(result.message).toBeNull();
      await jest.advanceTimersByTimeAsync(1000);
      expect(result.message).toMatch(/swap was stopped: .*other than/);
      expect(new Set(result.asked)).toEqual(new Set([FIRST, SECOND]));
    });

    it('its failed run does not wait longer than the 8 s', async () => {
      const result = swapWith({
        [FIRST]: () => after(4000, failedRun),
        [SECOND]: () => new Promise(() => {}),
        [THIRD]: () => new Promise(() => {}),
      });
      await jest.advanceTimersByTimeAsync(7900);
      expect(result.message).toBeNull();
      await jest.advanceTimersByTimeAsync(200);
      expect(result.message).not.toBeNull();
      expect(result.message).not.toMatch(/swap was stopped/);
    });

    it('the next answer decides when the 8 s are over', async () => {
      const result = swapWith({
        [FIRST]: () => new Promise(() => {}),
        [SECOND]: () => after(100, takesAnotherToken),
        [THIRD]: () => after(100, takesOnlyTheCoin),
      });
      await jest.advanceTimersByTimeAsync(7900);
      expect(result.message).toBeNull();
      await jest.advanceTimersByTimeAsync(200);
      expect(result.message).toMatch(/swap was stopped: .*other than/);
    });
  });

  // Before the next cases: one of them switches the test off for this node.
  // What the swap screen shows must also arrive, at the address it names.
  describe('what the swap pays out', () => {
    const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7';
    const CUSTOM = '0x7777777777777777777777777777777777777777';
    const paysOut = (to, units) => {
      const log = transferLog(USDT, units);
      log.topics = [TRANSFER_TOPIC, topicOf(coinSwap.to), topicOf(to)];
      return () => [
        {
          calls: [
            {status: '0x1', logs: [transferLog(NATIVE_LOG, 10n ** 18n), log]},
          ],
        },
      ];
    };
    const swapTo = async (address, simulate) => {
      const send = rpc(simulate);
      const error = await EVMChain('ethereum')
        .swap({
          swapData: coinSwap,
          from: WALLET,
          amount: '1',
          privateKey: `0x${'01'.repeat(32)}`,
          gasFee: 30000000000n,
          maxPriorityFeePerGas: 1000000000n,
          nonce: 1,
          payout: {
            address,
            symbol: 'USDT',
            amount: '2000',
            slippage: 1,
            contractAddress: USDT,
            decimal: 6,
          },
        })
        .catch(e => e);
      expect(send).not.toHaveBeenCalledWith(
        'eth_sendRawTransaction',
        expect.anything(),
      );
      return String(error?.message);
    };

    it.each([
      ['another address', WALLET, paysOut(CUSTOM, 2000000000)],
      ['nobody', WALLET, takesOnlyTheCoin],
      [
        'the wallet, not the address the user chose',
        CUSTOM,
        paysOut(WALLET, 2000000000),
      ],
    ])('is refused when it goes to %s', async (_, address, simulate) => {
      const message = await swapTo(address, simulate);
      expect(message).toBe(
        `The swap was stopped: the USDT would not arrive at ${address}. Choose another provider.`,
      );
    });

    it('is refused when it is far less than shown', async () => {
      const message = await swapTo(WALLET, paysOut(WALLET, 5000000));
      expect(message).toMatch(/only 5 of the 2000 USDT shown would arrive/);
    });

    it.each([
      ['the wallet', WALLET],
      ['the address the user chose', CUSTOM],
    ])('is sent when it arrives at %s', async (_, address) => {
      const message = await swapTo(address, paysOut(address, 1985000000));
      // It gets as far as signing, which the key made up here cannot do.
      expect(message).toMatch(/from mismatch/);
    });
  });

  it('logs a swap that no node could test, and only such a swap', async () => {
    const {logger} = require('services/logger');
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    rpc(() => {
      throw Object.assign(new Error('node is down'), {
        error: {code: -32000, message: 'header not found'},
      });
    });
    await swapCoin().catch(() => {});
    expect(warn).toHaveBeenCalledWith('swap.not_simulated', {
      chain: 'ethereum',
    });
    warn.mockClear();
    rpc(() => [
      {calls: [{status: '0x1', logs: [transferLog(NATIVE_LOG, 10n ** 18n)]}]},
    ]);
    await swapCoin().catch(() => {});
    expect(warn).not.toHaveBeenCalled();
    // The run failed, so what the swap moves is not known either.
    rpc(() => [{calls: [{status: '0x0', logs: []}]}]);
    await swapCoin().catch(() => {});
    expect(warn).toHaveBeenCalledWith('swap.not_simulated', {
      chain: 'ethereum',
      reason: 'reverted',
    });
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

  // The screen showed the fee of a gas limit; the node's need now is 200,000,
  // which gives 280,000 with the usual 40 %.
  describe('the gas limit the user confirmed', () => {
    const KEY = `0x${'01'.repeat(32)}`;
    const OWNER = new Wallet(KEY).address;
    const swapWith = async estimateGas => {
      // The run moves only the coin that was shown.
      rpc(() => [
        {
          calls: [
            {
              status: '0x1',
              logs: [
                {
                  ...transferLog(NATIVE_LOG, 10n ** 18n),
                  topics: [
                    TRANSFER_TOPIC,
                    topicOf(OWNER),
                    topicOf(`0x${'9'.repeat(40)}`),
                  ],
                },
              ],
            },
          ],
        },
      ]);
      const broadcast = jest
        .spyOn(JsonRpcProvider.prototype, 'broadcastTransaction')
        .mockImplementation(async raw => ({hash: Transaction.from(raw).hash}));
      const error = await EVMChain('ethereum')
        .swap({
          swapData: coinSwap,
          from: OWNER,
          amount: '1',
          privateKey: KEY,
          gasFee: 30000000000n,
          maxPriorityFeePerGas: 1000000000n,
          nonce: 1,
          estimateGas,
        })
        .then(
          () => null,
          e => e,
        );
      const raw = broadcast.mock.calls[0]?.[0];
      return {error, gasLimit: raw ? Transaction.from(raw).gasLimit : null};
    };

    it.each([
      ['the need fell: the smaller limit', 400000n, 280000n],
      ['the need is the same', 280000n, 280000n],
      ['the need rose by 10 %: the confirmed limit', 254545n, 254545n],
      ['the need rose by a sixth: still 20 % of room', 240000n, 240000n],
      ['no limit was given: as before', undefined, 280000n],
    ])('is never passed: %s', async (_, confirmed, signed) => {
      const {error, gasLimit} = await swapWith(confirmed);
      expect(error).toBeNull();
      expect(gasLimit).toBe(signed);
    });

    it.each([239999n, 215384n, 100000n])(
      'stops the swap when it leaves too little room: %s',
      async confirmed => {
        const {error, gasLimit} = await swapWith(confirmed);
        expect(error).toMatchObject({userTitle: 'Network fee changed'});
        expect(error.maybeSent).toBeFalsy();
        expect(gasLimit).toBeNull();
      },
    );
  });

  describe('a gas estimate that fails', () => {
    // As a node answers it: ethers turns every one into "missing revert data".
    let askedNodes;
    const answers = error => {
      askedNodes = new Set();
      jest
        .spyOn(JsonRpcProvider.prototype, '_send')
        .mockImplementation(async function (payload) {
          const {url} = this._getConnection();
          return [].concat(payload).map(({id, method}) => {
            if (method !== 'eth_estimateGas') {
              return {id, error: {code: -32601, message: 'method not found'}};
            }
            askedNodes.add(url);
            return {id, error};
          });
        });
    };
    const EXPIRED = /quote.*expired|expired/i;
    beforeEach(() => getFreeRPCUrl.mockReturnValue(['http://127.0.0.1:10']));
    afterEach(() => getFreeRPCUrl.mockReturnValue([]));
    const priceIt = () =>
      EVMChain('ethereum')
        .getEstimateSwapFee({
          swapData: coinSwap,
          fromAddress: WALLET,
          amount: '1',
        })
        .catch(e => e.message);
    const signIt = () => swapCoin().catch(e => e.message);

    it.each([
      ['a revert', {code: 3, message: 'execution reverted', data: '0x'}],
      [
        'a revert with a reason',
        {code: -32000, message: 'execution reverted: Return amount too low'},
      ],
      [
        'too little to pay',
        {code: -32000, message: 'insufficient funds for transfer'},
      ],
    ])('says the quote is over after %s', async (_, error) => {
      answers(error);
      expect(await priceIt()).toMatch(EXPIRED);
      expect(askedNodes.size).toBe(1);
      expect(await signIt()).toMatch(EXPIRED);
    });

    it.each([
      ['a rate limit', {code: -32005, message: 'daily request count exceeded'}],
      ['a used up plan', {code: -32029, message: 'Too many requests'}],
      ['a broken node', {code: -32603, message: 'Internal error'}],
    ])('says that no node answered after %s', async (_, error) => {
      answers(error);
      for (const ask of [priceIt, signIt]) {
        askedNodes.clear();
        const message = await ask();
        expect(message).not.toMatch(EXPIRED);
        expect(message).toMatch(/^The network/);
        expect(askedNodes.size).toBeGreaterThan(1);
      }
    });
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
