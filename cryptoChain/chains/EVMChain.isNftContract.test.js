/**
 * EVMChain.isNftContract: ERC-165 supportsInterface(0x80ac58cd). Only an
 * answer of true is an NFT; a revert means "not one". A node that cannot be
 * read moves on to the next, and when none answers the contract counts as an
 * NFT, so an approval amount is never offered on a guess.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.isNftContract.test.js
 */

const PROXY_URL = 'https://api.test/rpc/ethereum';
const FREE_1 = 'https://free1.test';

const providers = {};
// Exposed so tests can inspect what the Wallet was asked to populate / sign.
const walletCalls = {populate: [], sign: []};

jest.mock('ethers', () => {
  class FetchRequest {
    constructor(url) {
      this.url = url;
    }
  }
  class JsonRpcProvider {
    constructor(fetchRequest) {
      const url = fetchRequest.url.split('?')[0];
      const fake = providers[url];
      if (!fake) {
        throw new Error(`no fake provider for ${url}`);
      }
      Object.assign(this, fake);
    }
  }
  class Wallet {
    constructor(privateKey) {
      this.privateKey = privateKey;
      this.address = '0x2222222222222222222222222222222222222222';
    }
    connect(provider) {
      this.provider = provider;
      return this;
    }
    async populateTransaction(tx) {
      walletCalls.populate.push(tx);
      return {
        ...tx,
        nonce: tx.nonce ?? 7,
        gasLimit: tx.gasLimit ?? '0x5208',
        chainId: tx.chainId ?? 1,
      };
    }
    async signTransaction(tx) {
      walletCalls.sign.push(tx);
      return '0xf86c_signed';
    }
  }
  return {
    ethers: {Wallet},
    FetchRequest,
    JsonRpcProvider,
    Transaction: {from: () => ({hash: '0x' + 'ab'.repeat(32)})},
  };
});
jest.mock('ethers-decode-error', () => ({
  ErrorDecoder: {
    create: () => ({
      decode: async e => ({reason: e?.shortMessage ?? e?.message ?? null}),
    }),
  },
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
  getExplorerTxUrl: jest.fn(),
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

const loadChain = () => {
  let EVMChain;
  jest.isolateModules(() => {
    ({
      EVMChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain'));
  });
  return EVMChain('ethereum');
};

const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const SUPPORTS_ERC721 =
  '0x01ffc9a780ac58cd00000000000000000000000000000000000000000000000000000000';
const TRUE = `0x${'0'.repeat(63)}1`;
const FALSE = `0x${'0'.repeat(64)}`;
const reverted = () =>
  Object.assign(new Error('execution reverted'), {code: 'CALL_EXCEPTION'});
const offline = () => Object.assign(new Error('timeout'), {code: 'TIMEOUT'});
// ethers writes this for a node that is busy, too.
const busy = () =>
  Object.assign(new Error('missing revert data (action="call")'), {
    code: 'CALL_EXCEPTION',
    data: null,
    reason: null,
    info: {error: {code: -32005, message: 'rate limit exceeded'}},
  });

describe('EVMChain.isNftContract', () => {
  beforeEach(() => {
    providers[PROXY_URL] = {call: jest.fn()};
    providers[FREE_1] = {call: jest.fn()};
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('asks supportsInterface(0x80ac58cd) and reads true as an NFT', async () => {
    providers[PROXY_URL].call.mockResolvedValue(TRUE);
    await expect(
      loadChain().isNftContract({contractAddress: TOKEN}),
    ).resolves.toBe(true);
    expect(providers[PROXY_URL].call).toHaveBeenCalledWith({
      to: TOKEN,
      data: SUPPORTS_ERC721,
    });
  });

  it.each([
    ['false', async () => FALSE],
    ['an empty answer', async () => '0x'],
    ['a revert', async () => Promise.reject(reverted())],
  ])('is not an NFT for %s', async (_, answer) => {
    providers[PROXY_URL].call.mockImplementation(answer);
    await expect(
      loadChain().isNftContract({contractAddress: TOKEN}),
    ).resolves.toBe(false);
  });

  it.each([
    ['is offline', offline],
    ['is busy', busy],
  ])('asks the next node when one %s', async (_, error) => {
    providers[PROXY_URL].call.mockRejectedValue(error());
    providers[FREE_1].call.mockResolvedValue(TRUE);
    await expect(
      loadChain().isNftContract({contractAddress: TOKEN}),
    ).resolves.toBe(true);
    providers[FREE_1].call.mockResolvedValue(FALSE);
    await expect(
      loadChain().isNftContract({contractAddress: TOKEN}),
    ).resolves.toBe(false);
  });

  it('counts the contract as an NFT when no node answers', async () => {
    providers[PROXY_URL].call.mockRejectedValue(offline());
    providers[FREE_1].call.mockRejectedValue(offline());
    await expect(
      loadChain().isNftContract({contractAddress: TOKEN}),
    ).resolves.toBe(true);
  });
});
