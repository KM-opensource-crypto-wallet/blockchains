/**
 * EVMChain: a token contract that refuses a payment without failing. The
 * transaction succeeds, but no Transfer event leaves the account, its balance
 * stays, and the token answers "false" to the same transfer. That payment
 * counts as failed, and only that one.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.tokenNotMoved.test.js
 */

const PROXY_URL = 'https://api.test/rpc/ethereum';
const FREE_1 = 'https://free1.test';
const FROM = '0x2222222222222222222222222222222222222222';
const RECEIVER = '0x1111111111111111111111111111111111111111';
const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const OTHER_TOKEN = '0x9999999999999999999999999999999999999999';
const HASH = '0x' + 'ab'.repeat(32);

const providers = {};

jest.mock('ethers', () => {
  const actual = jest.requireActual('ethers');
  class FetchRequest {
    constructor(url) {
      this.url = url;
    }
  }
  class JsonRpcProvider {
    constructor(fetchRequest) {
      Object.assign(this, providers[fetchRequest.url.split('?')[0]]);
    }
  }
  return {...actual, FetchRequest, JsonRpcProvider};
});
jest.mock('ethers-decode-error', () => ({
  ErrorDecoder: {create: () => ({decode: async () => ({reason: null})})},
}));
jest.mock('@metamask/eth-sig-util', () => ({signTypedData: jest.fn()}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => PROXY_URL),
  getFreeRPCUrl: jest.fn(() => [FREE_1]),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  getRpcSessionHeaders: jest.fn(async () => null),
  isRpcProxyUrl: jest.fn(() => false),
  refreshSessionForReplay: jest.fn(async () => ''),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  deleteItemAtIndex: jest.fn(),
  getExplorerTxUrl: jest.fn(() => 'https://explorer.test/tx'),
  isEip1559NotSupported: jest.fn(() => false),
  isEip7702SupportedChain: jest.fn(() => false),
  isLayer2Chain: jest.fn(() => false),
  isSwapBlockingError: jest.fn(() => false),
  isValidEVMTransactionHash: hash => /^0x[0-9a-fA-F]{64}$/.test(hash || ''),
  parseBalance: jest.fn(),
  sleep: jest.fn(() => Promise.resolve()),
  SWAP_QUOTE_EXPIRED_ERROR: 'SWAP_QUOTE_EXPIRED',
  validateNumber: jest.fn(),
}));

const {Interface, id, toBeHex, zeroPadValue} = jest.requireActual('ethers');
const callOf = (name, ...args) =>
  new Interface([
    'function transfer(address,uint256)',
    'function approve(address,uint256)',
  ]).encodeFunctionData(name, args);
const TRANSFER = id('Transfer(address,address,uint256)');
const word = value => zeroPadValue(toBeHex(value), 32);

const event = (overrides = {}) => ({
  address: TOKEN.toLowerCase(),
  topics: [TRANSFER, word(FROM), word(RECEIVER)],
  data: word(5000n),
  ...overrides,
});

// The balance before the payment's block and in it, and what the token answers
// to the same transfer before that block.
const nodeSays = ({
  logs = [],
  balances = [9000n, 9000n],
  answer = word(0n),
  tx = {},
  status = 1,
}) => {
  const receipt = {
    hash: HASH,
    status,
    blockNumber: 100,
    logs,
    getBlock: async () => ({timestamp: 1700000000}),
    confirmations: async () => 3,
  };
  const call = jest.fn(async ({from, to, data, blockTag}) => {
    expect(to).toBe(TOKEN);
    if (data === sent.data) {
      expect({from, blockTag}).toEqual({from: FROM, blockTag: 99});
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    }
    expect(data).toBe(
      `0x70a08231${'0'.repeat(24)}${FROM.slice(2).toLowerCase()}`,
    );
    if (!balances) {
      throw new Error('missing trie node');
    }
    return word(balances[blockTag - 99]);
  });
  const sent = {
    hash: HASH,
    from: FROM,
    to: TOKEN,
    value: 0n,
    data: callOf('transfer', RECEIVER, 5000n),
    nonce: 3,
    ...tx,
  };
  for (const url of [PROXY_URL, FREE_1]) {
    providers[url] = {
      getTransactionReceipt: jest.fn(async () => receipt),
      getTransaction: jest.fn(async () => ({
        ...sent,
        blockNumber: 100,
        gasPrice: null,
      })),
      call,
    };
  }
  return {sent, receipt, call};
};

const load = sent => {
  let chain;
  jest.isolateModules(() => {
    const {
      EVMChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
    if (sent) {
      require('dok-wallet-blockchain-networks/helper/pendingPayment').rememberLocallySignedEvmTransaction(
        sent,
      );
    }
    chain = EVMChain('ethereum');
  });
  return chain;
};
const wait = ({sent}) =>
  load(sent).waitForConfirmation({
    transaction: HASH,
    interval: 1,
    retries: 5,
  });
const NOT_MOVED = {
  status: 'failed',
  hash: HASH,
  message: expect.stringMatching(/the token did not move/),
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('is a failed payment when no token left the account', async () => {
  await expect(wait(nodeSays({}))).resolves.toEqual(NOT_MOVED);
});

it('is one also when the wait goes through the answer of the broadcast', async () => {
  const {sent, receipt} = nodeSays({});
  await expect(
    load(sent).waitForConfirmation({
      transaction: {hash: HASH, wait: async () => receipt},
      interval: 1,
      retries: 5,
    }),
  ).resolves.toEqual(NOT_MOVED);
});

it.each([
  ['another token moved', [event({address: OTHER_TOKEN})]],
  [
    'the token of somebody else moved',
    [event({topics: [TRANSFER, word(RECEIVER), word(OTHER_TOKEN)]})],
  ],
  ['the token says that it moved nothing', [event({data: word(0n)})]],
])('is a failed payment when only %s', async (_, logs) => {
  await expect(wait(nodeSays({logs}))).resolves.toEqual(NOT_MOVED);
});

it.each([
  ['a normal token', {logs: [event()]}],
  [
    'a token that takes a fee',
    {
      logs: [
        event({
          topics: [TRANSFER, word(FROM), word(OTHER_TOKEN)],
          data: word(250n),
        }),
        event({data: word(4750n)}),
      ],
    },
  ],
  [
    'an old token that writes all fields into the data',
    {
      logs: [
        event({
          topics: [TRANSFER],
          data: `${word(FROM)}${word(RECEIVER).slice(2)}${word(5000n).slice(
            2,
          )}`,
        }),
      ],
    },
  ],
  ['a token without events', {balances: [9000n, 4000n]}],
  [
    'a token whose events come from another contract',
    {logs: [event({address: OTHER_TOKEN})], balances: [9000n, 4000n]},
  ],
  ['a token without events, when no node knows the balances', {balances: null}],
  // Another payment in the same block brought at least as much back.
  [
    'a token without events that was paid back in the same block',
    {answer: word(1n)},
  ],
  [
    'a token without events or an answer, with more coming in than going out',
    {balances: [9000n, 12000n], answer: '0x'},
  ],
  ['a transfer no node can repeat', {answer: new Error('execution reverted')}],
  ['a receipt without a list of events', {logs: null}],
  ['a payment of 0', {tx: {data: callOf('transfer', RECEIVER, 0n)}}],
  ['an approval', {tx: {data: callOf('approve', RECEIVER, 5000n)}}],
  ['a coin payment', {tx: {to: RECEIVER, value: 5n, data: '0x'}}],
])('is sent: %s', async (_, answer) => {
  await expect(wait(nodeSays(answer))).resolves.toMatchObject({
    hash: HASH,
    status: 1,
  });
});

it('asks for no balance when the event is there', async () => {
  const node = nodeSays({logs: [event()]});
  await wait(node);
  expect(node.call).not.toHaveBeenCalled();
});

it('does not wait long for the balances', async () => {
  const node = nodeSays({});
  node.call.mockImplementation(() => new Promise(() => {}));
  jest.useFakeTimers();
  try {
    const result = wait(node);
    await jest.advanceTimersByTimeAsync(8000);
    await expect(
      Promise.race([result, Promise.resolve('still waiting')]),
    ).resolves.toMatchObject({hash: HASH, status: 1});
  } finally {
    jest.useRealTimers();
  }
});

// Only what this app signed itself is known to be such a payment.
it('is sent when the app did not sign it', async () => {
  nodeSays({});
  await expect(wait({})).resolves.toMatchObject({status: 1});
});

it('stays a failed transaction when the network says so', async () => {
  await expect(wait(nodeSays({status: 0}))).resolves.toEqual({
    status: 'failed',
    hash: HASH,
  });
});

describe('the page of the payment', () => {
  const page = async answer => {
    nodeSays(answer);
    const {data} = await load().getTransaction({
      txHash: HASH,
      contractAddress: TOKEN,
      address: FROM,
    });
    return data;
  };

  it('shows it as failed', async () => {
    await expect(page({})).resolves.toMatchObject({
      status: 'FAILED',
      amount: '5000',
      to: RECEIVER,
    });
  });

  it.each([
    ['the event is there', {logs: [event()]}],
    ['the balance went down', {balances: [9000n, 4000n]}],
    ['no node knows the old balance any more', {balances: null}],
  ])('shows it as sent when %s', async (_, answer) => {
    await expect(page(answer)).resolves.toMatchObject({status: 'SUCCESS'});
  });
});
