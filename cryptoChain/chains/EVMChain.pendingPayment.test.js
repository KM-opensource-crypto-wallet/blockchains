/**
 * "Speed up" re-signs the payment the app itself signed, not what a network
 * node reports the payment to be.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.pendingPayment.test.js
 */

const PROXY_URL = 'https://api.test/rpc/ethereum';
const FREE_1 = 'https://free1.test';
const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const HASH = '0x' + 'ab'.repeat(32);
const OTHER = '0x9999999999999999999999999999999999999999';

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
      // The "signed bytes" carry what was signed, like a real raw tx does.
      return JSON.stringify({
        from: this.address,
        to: tx.to,
        value: String(tx.value ?? 0),
        data: tx.data ?? '0x',
        nonce: tx.nonce,
      });
    }
  }
  return {
    ethers: {Wallet},
    FetchRequest,
    JsonRpcProvider,
    Transaction: {
      from: raw => {
        try {
          return {hash: '0x' + 'ab'.repeat(32), ...JSON.parse(raw)};
        } catch (e) {
          return {hash: '0x' + 'ab'.repeat(32)};
        }
      },
    },
  };
});
// The pending list reports back to the store; only the calls matter here.
jest.mock('redux/store', () => ({store: {dispatch: jest.fn()}}), {
  virtual: true,
});
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  setPendingTransactions: jest.fn(payload => payload),
}));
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
  parseBalance: jest.fn(value => `formatted:${value}`),
  sleep: jest.fn(() => Promise.resolve()),
  SWAP_QUOTE_EXPIRED_ERROR: 'SWAP_QUOTE_EXPIRED',
  validateNumber: jest.fn(),
}));

const loadChain = () => {
  let loaded;
  let helper;
  jest.isolateModules(() => {
    loaded = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
    helper = require('dok-wallet-blockchain-networks/helper/pendingPayment');
  });
  return {
    chain: loaded.EVMChain('ethereum'),
    getLocallySigned: helper.getLocallySignedEvmTransaction,
  };
};

// What the wallet really sent, and what a node could claim instead.
const SAVED = {from: FROM, to: TO, value: '1000', data: '0x', nonce: 7};
const nodeCopy = change => ({
  hash: HASH,
  from: FROM,
  to: TO,
  value: 1000n,
  data: '0x',
  nonce: 7,
  ...change,
});

describe('EVMChain pending payment record', () => {
  beforeEach(() => {
    walletCalls.populate.length = 0;
    walletCalls.sign.length = 0;
    for (const url of [PROXY_URL, FREE_1]) {
      providers[url] = {
        broadcastTransaction: jest.fn(async () => ({hash: HASH})),
        getTransactionReceipt: jest.fn(async () => null),
        getTransaction: jest.fn(async () => nodeCopy()),
        getTransactionCount: jest.fn(async () => 7),
      };
    }
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('remembers what it signed, read from the signed bytes', async () => {
    const {chain, getLocallySigned} = loadChain();
    expect(getLocallySigned(HASH)).toBeNull();
    await chain.sendRawTransaction({
      payload: {
        transactionData: {from: FROM, to: TO, value: '1000', data: '0x'},
      },
      privateKey: '0xkey',
    });
    expect(getLocallySigned(HASH)).toEqual(SAVED);
    expect(getLocallySigned('0x' + 'cd'.repeat(32))).toBeNull();
    expect(getLocallySigned(undefined)).toBeNull();
  });

  describe('getTransactionForUpdate', () => {
    it('uses the saved record when the node reports another receiver, amount or data', async () => {
      const {chain} = loadChain();
      const changed = nodeCopy({to: OTHER, value: 999999n, data: '0xdeadbeef'});
      providers[PROXY_URL].getTransaction = jest.fn(async () => changed);
      providers[FREE_1].getTransaction = jest.fn(async () => changed);

      const tx = await chain.getTransactionForUpdate({
        from: FROM,
        txHash: HASH,
        decimals: 18,
        saved: SAVED,
      });

      expect(tx.to).toBe(TO);
      expect(tx.from).toBe(FROM);
      expect(tx.amount).toBe('formatted:1000');
      expect(tx.extraPendingTransactionData).toEqual({
        txHash: HASH,
        nonce: 7,
        data: '0x',
        value: '1000',
        from: FROM,
        to: TO,
        isLocallyVerified: true,
      });
    });

    it("falls back to the node copy, marked as not the app's own, when nothing was saved", async () => {
      const {chain} = loadChain();
      const tx = await chain.getTransactionForUpdate({
        from: FROM,
        txHash: HASH,
        decimals: 18,
      });
      expect(tx.to).toBe(TO);
      expect(tx.extraPendingTransactionData).toMatchObject({
        to: TO,
        value: '1000',
        nonce: 7,
        isLocallyVerified: false,
      });
    });

    it('ignores a saved record that is not a full one', async () => {
      const {chain} = loadChain();
      const tx = await chain.getTransactionForUpdate({
        from: FROM,
        txHash: HASH,
        decimals: 18,
        saved: {to: OTHER},
      });
      expect(tx.to).toBe(TO);
      expect(tx.extraPendingTransactionData.isLocallyVerified).toBe(false);
    });

    it("compares the saved nonce, not the node's, with the account", async () => {
      const {chain} = loadChain();
      // The node claims the payment has the account's current nonce; the
      // saved record says it is a later one, still queued.
      providers[PROXY_URL].getTransactionCount = jest.fn(async () => 5);
      providers[PROXY_URL].getTransaction = jest.fn(async () =>
        nodeCopy({nonce: 5}),
      );
      await expect(
        chain.getTransactionForUpdate({from: FROM, txHash: HASH, saved: SAVED}),
      ).rejects.toThrow('Transaction is in queue');
    });

    it('still refuses a transaction that is confirmed, not found, or from another address', async () => {
      const {chain} = loadChain();
      providers[PROXY_URL].getTransactionReceipt = jest.fn(async () => ({
        status: 1,
      }));
      await expect(
        chain.getTransactionForUpdate({from: FROM, txHash: HASH, saved: SAVED}),
      ).rejects.toThrow('already succeed');

      providers[PROXY_URL].getTransactionReceipt = jest.fn(async () => null);
      providers[PROXY_URL].getTransaction = jest.fn(async () => null);
      providers[FREE_1].getTransaction = jest.fn(async () => null);
      await expect(
        chain.getTransactionForUpdate({from: FROM, txHash: HASH, saved: SAVED}),
      ).rejects.toThrow('Transaction not found');

      providers[PROXY_URL].getTransaction = jest.fn(async () => nodeCopy());
      await expect(
        chain.getTransactionForUpdate({from: OTHER, txHash: HASH}),
      ).rejects.toThrow('not sent from this wallet');
    });
  });

  describe('pending list', () => {
    const HASH_B = '0x' + 'cd'.repeat(32);
    const SAVED_B = {from: FROM, to: OTHER, value: '5', data: '0x', nonce: 6};

    it('shows and re-signs the saved record of each transaction, matched by hash', async () => {
      const {chain} = loadChain();
      // The node lies about the first one and answers in another order than
      // the stored list (the later nonce is stored first).
      const byHash = {
        [HASH]: nodeCopy({to: OTHER, value: 999999n}),
        [HASH_B]: {...nodeCopy(), hash: HASH_B, nonce: 6, to: OTHER, value: 5n},
      };
      for (const url of [PROXY_URL, FREE_1]) {
        providers[url].getTransaction = jest.fn(async hash => byHash[hash]);
      }

      const list = await chain.getTransactions({
        address: FROM,
        key: 'k',
        pendingTransactions: [
          {hash: HASH, date: 'd1', sent: SAVED},
          {hash: HASH_B, date: 'd2', sent: SAVED_B},
        ],
      });

      const first = list.find(tx => tx.link === HASH);
      const second = list.find(tx => tx.link === HASH_B);
      expect(first.to).toBe(TO);
      expect(first.date).toBe('d1');
      expect(first.extraPendingTransactionData).toMatchObject({
        txHash: HASH,
        to: TO,
        value: '1000',
        nonce: 7,
        isLocallyVerified: true,
      });
      expect(second.date).toBe('d2');
      expect(second.extraPendingTransactionData).toMatchObject({
        txHash: HASH_B,
        to: OTHER,
        value: '5',
        nonce: 6,
        isLocallyVerified: true,
      });
    });

    it('marks a transaction stored without a record as taken from the network', async () => {
      const {chain} = loadChain();
      const list = await chain.getTransactions({
        address: FROM,
        key: 'k',
        pendingTransactions: [{hash: HASH, date: 'd1'}],
      });
      expect(list).toHaveLength(1);
      expect(list[0].extraPendingTransactionData).toMatchObject({
        to: TO,
        value: '1000',
        isLocallyVerified: false,
      });
    });
  });
});
