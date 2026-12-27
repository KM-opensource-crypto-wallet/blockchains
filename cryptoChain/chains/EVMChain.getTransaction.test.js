/**
 * EVMChain.getTransaction backs the transaction details page. A token's page
 * shows only a transfer call to that token's own contract, and a coin's page
 * only the coin amount; any other transaction gives no data.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.getTransaction.test.js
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
      const fake = providers[fetchRequest.url.split('?')[0]];
      if (!fake) {
        throw new Error(`no fake provider for ${fetchRequest.url}`);
      }
      Object.assign(this, fake);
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

const {Interface} = jest.requireActual('ethers');
const transferData = amount =>
  new Interface([
    'function transfer(address to, uint256 amount)',
  ]).encodeFunctionData('transfer', [RECEIVER, amount]);

const loadChain = () => {
  let loaded;
  jest.isolateModules(() => {
    loaded = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
  });
  return loaded.EVMChain('ethereum');
};

const nodeReturns = tx => {
  for (const url of [PROXY_URL, FREE_1]) {
    providers[url] = {
      getTransaction: jest.fn(async () => ({
        hash: HASH,
        from: FROM,
        value: 0n,
        data: '0x',
        blockNumber: null,
        gasPrice: null,
        ...tx,
      })),
      getTransactionReceipt: jest.fn(async () => null),
    };
  }
};

describe('EVMChain.getTransaction', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reads a transfer call to the token's own contract on its page", async () => {
    nodeReturns({to: TOKEN.toLowerCase(), data: transferData(5000n)});
    const {data} = await loadChain().getTransaction({
      txHash: HASH,
      contractAddress: TOKEN,
    });
    expect(data).toMatchObject({
      link: HASH,
      from: FROM,
      to: RECEIVER,
      amount: '5000',
      status: 'PENDING',
    });
  });

  // A stake, a claim, an approval, another token or a coin payment: the page
  // still learns how it ended, never an amount or receiver of this token.
  const receiptOf = status => ({
    status,
    blockNumber: 100,
    gasUsed: 21000n,
    getBlock: async () => ({timestamp: 1700000000}),
    confirmations: async () => 3,
  });
  const setReceipt = receipt => {
    for (const url of [PROXY_URL, FREE_1]) {
      providers[url].getTransactionReceipt = jest.fn(async () => receipt);
    }
  };
  it.each([
    [
      'another call to the token',
      {to: TOKEN, data: '0x095ea7b3' + '00'.repeat(64)},
    ],
    [
      'a transfer of another token',
      {to: OTHER_TOKEN, data: transferData(5000n)},
    ],
    ['a coin payment', {to: RECEIVER, value: 10n ** 18n}],
  ])('gives only the status on a token page for %s', async (_, tx) => {
    const lookup = () =>
      loadChain().getTransaction({txHash: HASH, contractAddress: TOKEN});
    nodeReturns(tx);
    expect(await lookup()).toEqual({
      data: {
        isStatusOnly: true,
        link: HASH,
        status: 'PENDING',
        blockNumber: null,
        blockTimestamp: null,
        confirmations: null,
      },
    });
    nodeReturns({...tx, blockNumber: 100});
    setReceipt(receiptOf(1));
    expect(await lookup()).toEqual({
      data: {
        isStatusOnly: true,
        link: HASH,
        status: 'SUCCESS',
        blockNumber: 100,
        blockTimestamp: '0x6553f100',
        confirmations: 3,
      },
    });
    setReceipt(receiptOf(0));
    expect((await lookup()).data.status).toBe('FAILED');
  });

  describe('a token that takes a fee', () => {
    const {id, toBeHex, zeroPadValue} = jest.requireActual('ethers');
    const moved = (to, amount, address = TOKEN.toLowerCase()) => ({
      address,
      topics: [
        id('Transfer(address,address,uint256)'),
        zeroPadValue(FROM, 32),
        zeroPadValue(to, 32),
      ],
      data: toBeHex(amount, 32),
    });
    const amountWith = async logs => {
      nodeReturns({to: TOKEN, data: transferData(5000n), blockNumber: 100});
      setReceipt({...receiptOf(1), logs});
      const {data} = await loadChain().getTransaction({
        txHash: HASH,
        contractAddress: TOKEN,
      });
      expect(data).toMatchObject({to: RECEIVER, status: 'SUCCESS'});
      return data.amount;
    };

    it('shows what the receiver got', async () => {
      expect(
        await amountWith([
          moved(OTHER_TOKEN, 250n),
          moved(RECEIVER, 9n, OTHER_TOKEN),
          moved(RECEIVER, 4750n),
        ]),
      ).toBe('4750');
    });

    // A payment through the batch contract of the wallet's own account.
    it.each([
      ['one receiver', [RECEIVER], [4750n], '4750'],
      ['two receivers', [RECEIVER, OTHER_TOKEN], [4750n, 4750n], '9500'],
      ['no report of the token', [RECEIVER, OTHER_TOKEN], [], '10000'],
    ])(
      'shows what a batch paid out (%s)',
      async (_, receivers, got, expected) => {
        const token = new Interface(['function transfer(address,uint256)']);
        const batch = new Interface([
          'function execute((address,uint256,bytes)[])',
        ]);
        const calls = receivers.map(to => [
          TOKEN,
          0n,
          token.encodeFunctionData('transfer', [to, 5000n]),
        ]);
        nodeReturns({
          to: FROM,
          data: batch.encodeFunctionData('execute', [calls]),
          blockNumber: 100,
        });
        setReceipt({
          ...receiptOf(1),
          logs: got.map((amount, index) => moved(receivers[index], amount)),
        });
        const {data} = await loadChain().getTransaction({
          txHash: HASH,
          contractAddress: TOKEN,
        });
        expect(data).toMatchObject({to: RECEIVER, amount: expected});
        // Somebody else got it: only their own part is theirs.
        const {data: own} = await loadChain().getTransaction({
          txHash: HASH,
          contractAddress: TOKEN,
          address: OTHER_TOKEN,
        });
        const isPaid = receivers.includes(OTHER_TOKEN);
        expect(own).toMatchObject({
          to: isPaid ? OTHER_TOKEN : RECEIVER,
          amount: isPaid ? `${got[1] ?? 5000}` : expected,
        });
      },
    );

    it('shows the amount of the call when the token reports no transfer', async () => {
      expect(await amountWith([])).toBe('5000');
      expect(await amountWith(undefined)).toBe('5000');
      expect(await amountWith([{address: TOKEN, topics: [], data: '0x'}])).toBe(
        '5000',
      );
    });
  });

  it('shows only the coin amount on the coin page', async () => {
    nodeReturns({to: OTHER_TOKEN, data: transferData(5000n)});
    const chain = loadChain();
    const token = await chain.getTransaction({
      txHash: HASH,
      contractAddress: null,
    });
    expect(token.data).toMatchObject({to: OTHER_TOKEN, amount: '0'});

    nodeReturns({to: RECEIVER, value: 10n ** 18n});
    const coin = await chain.getTransaction({txHash: HASH});
    expect(coin.data).toMatchObject({
      to: RECEIVER,
      amount: '1000000000000000000',
    });
  });
});
