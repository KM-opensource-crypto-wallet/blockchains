/**
 * EVMChain send / sendToken sign what the user confirmed, or nothing:
 * only Max follows the balance, the receiver must be an address, a token is
 * scaled by the decimals the wallet shows, and a broadcast whose answer was
 * lost is reported as maybe sent.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.send.test.js
 */
import {ethers, JsonRpcProvider, Transaction} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
let mockFreeUrls = [];
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'http://127.0.0.1:9'),
  getFreeRPCUrl: jest.fn(() => mockFreeUrls),
}));

const KEY = `0x${'01'.repeat(32)}`;
const FROM = new ethers.Wallet(KEY).address;
const TO = '0x1111111111111111111111111111111111111111';
const TOKEN = '0x3333333333333333333333333333333333333333';
const GWEI = 10n ** 9n;
const ETH = 10n ** 18n;
const GAS = 21000n;
const GAS_PRICE = 10n * GWEI;
const FEE = GAS * GAS_PRICE;

let broadcast;
const signedTx = () => Transaction.from(broadcast.mock.calls[0][0]);

const node = ({balance = ETH, decimals = 6n} = {}) => {
  const proto = JsonRpcProvider.prototype;
  jest.spyOn(proto, 'estimateGas').mockResolvedValue(GAS);
  jest.spyOn(proto, 'getFeeData').mockResolvedValue({
    gasPrice: GAS_PRICE,
    maxFeePerGas: GAS_PRICE,
    maxPriorityFeePerGas: GWEI,
  });
  jest.spyOn(proto, 'getBalance').mockResolvedValue(balance);
  jest.spyOn(proto, 'getTransactionCount').mockResolvedValue(4);
  jest.spyOn(proto, 'getTransaction').mockResolvedValue(null);
  jest
    .spyOn(proto, 'call')
    .mockResolvedValue(
      ethers.AbiCoder.defaultAbiCoder().encode(['uint8'], [decimals]),
    );
  broadcast = jest
    .spyOn(proto, 'broadcastTransaction')
    .mockImplementation(async raw => ({hash: Transaction.from(raw).hash}));
};

const sendCoin = fields =>
  EVMChain('ethereum').send({
    from: FROM,
    to: TO,
    amount: '1',
    privateKey: KEY,
    ...fields,
  });

const sendToken = fields =>
  EVMChain('ethereum').sendToken({
    from: FROM,
    to: TO,
    amount: '1.5',
    privateKey: KEY,
    contractAddress: TOKEN,
    decimal: 6,
    ...fields,
  });

describe('EVMChain send', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('signs the confirmed amount when the balance covers it and the fee', async () => {
    node({balance: 2n * ETH});
    await sendCoin({isMax: false});
    expect(signedTx().value).toBe(ETH);
  });

  it('refuses, and signs nothing, when the balance no longer covers a typed amount', async () => {
    node({balance: ETH});
    await expect(sendCoin({isMax: false})).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/Nothing was sent/),
    });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('lets Max follow the balance', async () => {
    node({balance: ETH});
    await sendCoin({isMax: true});
    expect(signedTx().value).toBe(ETH - FEE);
  });

  it.each([undefined, null, '', 'not-an-address', `${TO}00`])(
    'refuses the receiver %p before anything is asked of a node',
    async to => {
      node();
      await expect(sendCoin({to})).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
      });
      expect(JsonRpcProvider.prototype.estimateGas).not.toHaveBeenCalled();
      expect(broadcast).not.toHaveBeenCalled();
    },
  );

  it('marks a broadcast whose answer was lost as maybe sent', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRejectedValue(
      Object.assign(new Error('timeout'), {code: 'TIMEOUT'}),
    );
    await expect(sendCoin()).rejects.toMatchObject({maybeSent: true});
  });

  it('marks an approval whose answer was lost as maybe sent', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRejectedValue(
      Object.assign(new Error('timeout'), {code: 'TIMEOUT'}),
    );
    const error = await EVMChain('ethereum')
      .approve({
        from: FROM,
        privateKey: KEY,
        contractAddress: TOKEN,
        spenderAddress: TO,
        amountInWei: 5n,
        allowance: 0n,
        nonce: 4,
        estimateGas: 50000n,
      })
      .catch(e => e);
    expect(error).toMatchObject({maybeSent: true, message: 'timeout'});
    expect(error.txHash).toBe(signedTx().hash);
  });

  it('does not mark a broadcast the node refused', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRejectedValue(
      Object.assign(new Error('insufficient funds for gas * price + value'), {
        code: 'INSUFFICIENT_FUNDS',
      }),
    );
    const error = await sendCoin().catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.maybeSent).toBeUndefined();
  });

  it('is sent when the node took it but did not answer the block number asked beside it', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRestore();
    const taken = [];
    jest
      .spyOn(JsonRpcProvider.prototype, '_perform')
      .mockImplementation(async ({method, signedTransaction}) => {
        if (method === 'broadcastTransaction') {
          taken.push(Transaction.from(signedTransaction).hash);
          return taken[0];
        }
        throw Object.assign(new Error('server response 429'), {
          code: 'SERVER_ERROR',
          response: {statusCode: 429},
        });
      });
    const sent = await sendCoin({isMax: false});
    expect(taken).toHaveLength(1);
    expect(sent?.hash ?? sent).toBe(taken[0]);
  });

  // A made-up block number while it waits makes ethers go through every block
  // since the first one, and the app stands still.
  it('hears of a block number the node could not give while it waits', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRestore();
    let isDown = false;
    jest
      .spyOn(JsonRpcProvider.prototype, '_perform')
      .mockImplementation(async ({method, signedTransaction}) => {
        if (isDown) {
          throw Object.assign(new Error('server response 429'), {
            code: 'SERVER_ERROR',
          });
        }
        return method === 'broadcastTransaction'
          ? Transaction.from(signedTransaction).hash
          : 24000000;
      });
    const {provider} = await sendCoin({isMax: false});
    isDown = true;
    // ethers keeps an answer for 250 ms.
    await new Promise(resolve => setTimeout(resolve, 300));
    await expect(provider.getBlockNumber()).rejects.toThrow('429');
  });

  it('names the payment that may have been sent', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRejectedValue(
      Object.assign(new Error('timeout'), {code: 'TIMEOUT'}),
    );
    const error = await sendCoin().catch(e => e);
    expect(error.txHash).toBe(signedTx().hash);
  });

  describe('premium and free nodes', () => {
    const refusal = (message, code = 'UNKNOWN_ERROR') =>
      Object.assign(new Error(message), {code});
    const rateLimited = () =>
      refusal('server response 429 Too Many Requests', 'SERVER_ERROR');
    const answers = (...errors) => {
      node({balance: 2n * ETH});
      errors.forEach(error => broadcast.mockRejectedValueOnce(error));
    };
    beforeEach(() => {
      mockFreeUrls = ['http://127.0.0.1:10'];
    });
    afterEach(() => {
      mockFreeUrls = [];
    });

    // A rate limit (HTTP 429) means the node did not take the request.
    it.each([
      [
        'a fee below the base fee, then a rate limit',
        refusal('max fee per gas less than block base fee'),
        rateLimited(),
      ],
      [
        'an underpriced replacement, then a rate limit',
        refusal('replacement fee too low', 'REPLACEMENT_UNDERPRICED'),
        rateLimited(),
      ],
      [
        'a rate limit, then too little to pay',
        rateLimited(),
        refusal('insufficient funds for gas', 'INSUFFICIENT_FUNDS'),
      ],
    ])(
      'reports the refusal, not maybe sent, for %s',
      async (_, premium, free) => {
        answers(premium, free);
        const thrown = premium.code === 'SERVER_ERROR' ? free : premium;
        const error = await sendCoin().catch(e => e);
        expect(error.message).toBe(thrown.message);
        expect(error.maybeSent).toBeUndefined();
      },
    );

    // A node whose answer was lost may have taken it, and it can still be
    // mined, whatever another node said.
    it.each([
      [
        'a lost answer, then an underpriced replacement',
        refusal('timeout', 'TIMEOUT'),
        refusal('replacement fee too low', 'REPLACEMENT_UNDERPRICED'),
      ],
      [
        'a fee below the base fee, then a lost connection',
        refusal('max fee per gas less than block base fee'),
        refusal('connection reset', 'NETWORK_ERROR'),
      ],
      [
        'a gateway error, then too little to pay',
        Object.assign(
          refusal('server response 502 Bad Gateway', 'SERVER_ERROR'),
          {
            response: {statusCode: 502},
          },
        ),
        refusal('insufficient funds for gas', 'INSUFFICIENT_FUNDS'),
      ],
    ])('marks it maybe sent for %s', async (_, premium, free) => {
      answers(premium, free);
      await expect(sendCoin()).rejects.toMatchObject({maybeSent: true});
    });

    it.each([
      ['rate limits', rateLimited(), rateLimited()],
      [
        'a refused HTTP request and a rate limit',
        Object.assign(
          refusal('server response 403 Forbidden', 'SERVER_ERROR'),
          {
            response: {statusCode: 403},
          },
        ),
        refusal('too many requests', 'SERVER_ERROR'),
      ],
    ])(
      'does not mark it maybe sent when every node answered with %s',
      async (_, premium, free) => {
        answers(premium, free);
        const error = await sendCoin().catch(e => e);
        expect(error).toBeInstanceOf(Error);
        expect(error.maybeSent).toBeUndefined();
      },
    );

    // "Nonce too low" is what the next node says once this very transaction,
    // taken by a node whose answer was lost, is in a block.
    it('marks "nonce too low" after a lost answer as maybe sent', async () => {
      answers(
        refusal('timeout', 'TIMEOUT'),
        refusal('nonce too low: next nonce 5, tx nonce 4', 'NONCE_EXPIRED'),
      );
      await expect(sendCoin()).rejects.toMatchObject({maybeSent: true});
    });

    it('keeps "nonce too low" alone for the "Already sent" notice', async () => {
      answers(
        refusal('nonce too low: next nonce 5, tx nonce 4', 'NONCE_EXPIRED'),
        refusal('nonce too low: next nonce 5, tx nonce 4', 'NONCE_EXPIRED'),
      );
      const error = await sendCoin().catch(e => e);
      expect(error.message).toMatch(/nonce too low/);
      expect(error.maybeSent).toBeUndefined();
    });

    it('marks it maybe sent when no node refused it and one answer was lost', async () => {
      // A node's own trouble (not the transaction's) is not a refusal.
      answers(refusal('rate limit exceeded'), refusal('timeout', 'TIMEOUT'));
      await expect(sendCoin()).rejects.toMatchObject({maybeSent: true});
    });
  });
});

describe('EVMChain swap', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps a swap whose answer was lost marked as maybe sent', async () => {
    node({balance: 2n * ETH});
    broadcast.mockRejectedValue(
      Object.assign(new Error('timeout'), {code: 'TIMEOUT'}),
    );
    await expect(
      EVMChain('ethereum').swap({
        from: FROM,
        to: TO,
        amount: '1',
        privateKey: KEY,
        estimateGas: GAS,
        gasFee: GAS_PRICE,
        maxPriorityFeePerGas: GWEI,
        nonce: 4,
      }),
    ).rejects.toMatchObject({maybeSent: true});
  });
});

describe('EVMChain sendToken', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const transferAmount = () =>
    new ethers.Interface([
      'function transfer(address,uint256)',
    ]).decodeFunctionData('transfer', signedTx().data)[1];

  it('scales the amount by the decimals the wallet shows', async () => {
    node({decimals: 6n});
    await sendToken();
    expect(transferAmount()).toBe(1500000n);
  });

  it('puts only an amount with the decimals of the token into a batch', async () => {
    const createCall = decimals =>
      EVMChain('ethereum').createTokenCall({
        contractAddress: TOKEN,
        toAddress: TO,
        amount: '1.5',
        decimals,
      });
    node({decimals: 6n});
    const [target, value, data] = await createCall(6);
    expect([target, value]).toEqual([TOKEN, '0']);
    expect(BigInt(`0x${data.slice(-64)}`)).toBe(1500000n);
    await expect(createCall(18)).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
    });
    await expect(createCall(undefined)).rejects.toThrow(/different decimals/);
  });

  it.each([
    ['the contract reports other decimals', {decimals: 18n}, {}],
    [
      'the wallet has no decimals for the token',
      {decimals: 6n},
      {decimal: undefined},
    ],
  ])('refuses, and signs nothing, when %s', async (_, chain, fields) => {
    node(chain);
    await expect(sendToken(fields)).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
    });
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('Remove Delegation', () => {
  const revoke = () => EVMChain('ethereum').revokeDelegation({privateKey: KEY});
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    node();
    mockFreeUrls = ['http://127.0.0.1:10'];
  });
  afterEach(() => {
    mockFreeUrls = [];
    jest.restoreAllMocks();
  });

  it('signs a transaction to the own account that takes the delegation away', async () => {
    const {hash} = await revoke();
    const tx = signedTx();
    expect(hash).toBe(tx.hash);
    expect(tx).toMatchObject({type: 4, from: FROM, to: FROM, nonce: 4});
    expect(tx.value).toBe(0n);
    expect(tx.gasLimit).toBe(50000n);
    expect(tx.authorizationList).toHaveLength(1);
    const [{address, nonce, chainId}] = tx.authorizationList;
    expect(address).toBe(ethers.ZeroAddress);
    // The payment itself takes the first number.
    expect(nonce).toBe(5n);
    expect(chainId).toBe(tx.chainId);
  });

  // It was signed anew for the next node: with the first one in a block by
  // then, a second removal was paid for.
  it('is signed once, and says that it may have been sent', async () => {
    broadcast.mockRejectedValue(
      Object.assign(new Error('timeout'), {code: 'TIMEOUT'}),
    );
    const error = await revoke().catch(e => e);
    expect(error).toMatchObject({maybeSent: true});
    const sent = broadcast.mock.calls.map(([raw]) => raw);
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent).size).toBe(1);
  });
});
