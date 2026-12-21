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

  it('gives no data on a token page for a transfer of another token', async () => {
    nodeReturns({to: OTHER_TOKEN, data: transferData(5000n)});
    const result = await loadChain().getTransaction({
      txHash: HASH,
      contractAddress: TOKEN,
    });
    expect(result).toEqual({data: null});
  });

  it('gives no data on a token page for a coin payment or another call', async () => {
    nodeReturns({to: RECEIVER, value: 10n ** 18n});
    const chain = loadChain();
    expect(
      await chain.getTransaction({txHash: HASH, contractAddress: TOKEN}),
    ).toEqual({data: null});
    nodeReturns({to: TOKEN, data: '0x095ea7b3' + '00'.repeat(64)});
    expect(
      await chain.getTransaction({txHash: HASH, contractAddress: TOKEN}),
    ).toEqual({data: null});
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
