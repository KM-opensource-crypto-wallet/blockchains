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
// A rollup's gas oracle: the L1 data fee for the bytes it is given.
let mockLayer2 = false;
const mockGetL1Fee = jest.fn();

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
  class Contract {
    getL1Fee(bytes) {
      return mockGetL1Fee(bytes);
    }
  }
  class Transaction {
    static from(raw) {
      try {
        return {hash: '0x' + 'ab'.repeat(32), ...JSON.parse(raw)};
      } catch (e) {
        return {hash: '0x' + 'ab'.repeat(32)};
      }
    }
    get serialized() {
      return JSON.stringify({to: this.to, data: this.data});
    }
  }
  return {
    ethers: {Wallet, Contract},
    FetchRequest,
    JsonRpcProvider,
    Transaction,
  };
});
// The saved list of waiting payments, changed as the slice changes it.
let mockSavedPayments = [];
jest.mock('redux/store', () => ({
  store: {
    dispatch: change => {
      mockSavedPayments = change(mockSavedPayments);
    },
  },
}));
jest.mock('dok-wallet-blockchain-networks/redux/wallets/walletsSlice', () => ({
  setPendingTransactions:
    ({value}) =>
    () =>
      value,
  removePendingTransactions:
    ({value}) =>
    saved =>
      saved.filter(item => item.hash !== value),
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
// Empty unless a test adds the explorer of a chain.
const mockEvmServices = {};
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: mockEvmServices,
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
  // Changes the list it is given, like the real one.
  deleteItemAtIndex: (list, index) => ({
    deletedObject: list.splice(index, 1)[0],
    updatedArray: list,
  }),
  getExplorerTxUrl: jest.fn(),
  isEip1559NotSupported: jest.fn(() => false),
  isEip7702SupportedChain: jest.fn(() => false),
  isLayer2Chain: jest.fn(() => mockLayer2),
  isSwapBlockingError: jest.fn(() => false),
  isValidEVMTransactionHash: hash => /^0x[0-9a-fA-F]{64}$/.test(hash || ''),
  parseBalance: jest.fn(value => `formatted:${value}`),
  sleep: jest.fn(() => Promise.resolve()),
  SWAP_QUOTE_EXPIRED_ERROR: 'SWAP_QUOTE_EXPIRED',
  validateNumber: jest.fn(value => Number(value) || 0),
}));

const loadChain = (chainName = 'ethereum') => {
  let loaded;
  let helper;
  jest.isolateModules(() => {
    loaded = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
    helper = require('dok-wallet-blockchain-networks/helper/pendingPayment');
  });
  return {
    chain: loaded.EVMChain(chainName),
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

  describe('pending payments and the history of the address', () => {
    const OTHER_HASH = '0x' + 'cd'.repeat(32);
    const historyRow = change => ({
      hash: OTHER_HASH,
      nonce: '7',
      from: OTHER,
      to: FROM,
      value: '1',
      timeStamp: '1700000000',
      confirmations: '3',
      txreceipt_status: '1',
      input: '0x',
      ...change,
    });
    const LISTS = [
      ['getTransactions', {}],
      ['getTokenTransactions', {contractAddress: TO, decimal: 6}],
    ];
    const pendingLinks = async (method, extra, rows) => {
      mockEvmServices.ethereum = {getTransactions: async () => ({data: rows})};
      const list = await loadChain().chain[method]({
        address: FROM,
        key: 'key',
        pendingTransactions: [
          {hash: HASH, date: '2026-12-24T00:00:00.000Z', sent: SAVED},
        ],
        ...extra,
      });
      return list.filter(item => item.status === 'PENDING').map(i => i.link);
    };
    afterEach(() => {
      delete mockEvmServices.ethereum;
    });

    it.each(LISTS)(
      '%s keeps a payment when somebody else used the same nonce',
      async (method, extra) => {
        expect(await pendingLinks(method, extra, [historyRow()])).toEqual([
          HASH,
        ]);
      },
    );

    it.each(LISTS)(
      "%s drops a payment once the wallet's own transaction took its nonce",
      async (method, extra) => {
        expect(
          await pendingLinks(method, extra, [
            historyRow({from: FROM, to: OTHER}),
          ]),
        ).toEqual([]);
      },
    );

    it.each(LISTS)(
      '%s lists all payments newest first',
      async (method, extra) => {
        const at = date => String(new Date(date) / 1000);
        const newest = '0x' + '11'.repeat(32);
        const oldest = '0x' + '22'.repeat(32);
        mockEvmServices.ethereum = {
          getTransactions: async () => ({
            data: [
              historyRow({hash: newest, timeStamp: at('2026-12-26')}),
              historyRow({hash: oldest, timeStamp: at('2026-12-20')}),
            ],
          }),
        };
        const list = await loadChain().chain[method]({
          address: FROM,
          key: 'key',
          pendingTransactions: [
            {hash: HASH, date: '2026-12-24T00:00:00.000Z', sent: SAVED},
          ],
          ...extra,
        });
        expect(list.map(({link}) => link)).toEqual([newest, HASH, oldest]);
      },
    );

    // No node ever got it, so it has no row of its own.
    describe('a saved payment that no node knows', () => {
      const savedAfter = async (method, extra, row) => {
        for (const url of [PROXY_URL, FREE_1]) {
          providers[url].getTransaction = jest.fn(async () => null);
        }
        mockSavedPayments = [{hash: HASH, date: 'd1', sent: SAVED}];
        mockEvmServices.ethereum = {
          getTransactions: async () => ({data: [row]}),
        };
        await loadChain().chain[method]({
          address: FROM,
          key: 'key',
          pendingTransactions: mockSavedPayments,
          ...extra,
        });
        return mockSavedPayments.map(({hash}) => hash);
      };

      it.each(LISTS)(
        '%s forgets it once another payment took its nonce',
        async (method, extra) => {
          const row = historyRow({from: FROM, to: OTHER});
          expect(await savedAfter(method, extra, row)).toEqual([]);
        },
      );

      it.each(LISTS)('%s keeps it until then', async (method, extra) => {
        expect(await savedAfter(method, extra, historyRow())).toEqual([HASH]);
        const older = historyRow({from: FROM, to: OTHER, nonce: '1'});
        expect(await savedAfter(method, extra, older)).toEqual([HASH]);
      });
    });

    describe('a payment sent while the history is read', () => {
      const NEW_PAYMENT = {hash: '0x' + 'ef'.repeat(32)};
      const sendAnother = () => {
        mockSavedPayments = [NEW_PAYMENT, ...mockSavedPayments];
      };
      beforeEach(() => {
        mockSavedPayments = [{hash: HASH, date: 'd1', sent: SAVED}];
      });
      const readHistory = (method, extra) =>
        loadChain().chain[method]({
          address: FROM,
          key: 'key',
          pendingTransactions: mockSavedPayments,
          ...extra,
        });
      // Without a history the caller gets an error that carries them.
      const readUnread = (method, extra) =>
        readHistory(method, extra).then(
          () => {
            throw new Error('It must not look like a history');
          },
          ({savedPayments}) => savedPayments,
        );

      it.each(LISTS)(
        '%s keeps it when the history settles an older one',
        async (method, extra) => {
          mockEvmServices.ethereum = {
            getTransactions: async () => {
              sendAnother();
              return {data: [historyRow({hash: HASH, from: FROM, to: TO})]};
            },
          };
          await readHistory(method, extra);
          expect(mockSavedPayments).toEqual([NEW_PAYMENT]);
        },
      );

      it.each(LISTS)(
        '%s keeps the older one too when the history cannot be read',
        async (method, extra) => {
          mockEvmServices.ethereum = {
            getTransactions: async () => ({
              data: [
                historyRow({hash: HASH, from: FROM, to: TO}),
                historyRow({value: 'not a number'}),
              ],
            }),
          };
          const shown = await readUnread(method, extra);
          expect(shown.map(({link}) => link)).toEqual([HASH]);
          expect(mockSavedPayments.map(({hash}) => hash)).toEqual([HASH]);
        },
      );

      // Not shown, it would look as if nothing was sent, and be paid again.
      it.each(
        LISTS.flatMap(([method, extra]) => [
          [method, 'does not answer', extra, async () => undefined],
          [
            method,
            'fails',
            extra,
            async () => {
              throw new Error('explorer down');
            },
          ],
        ]),
      )(
        '%s shows it while the explorer %s',
        async (method, _, extra, getTransactions) => {
          mockEvmServices.ethereum = {getTransactions};
          const shown = await readUnread(method, extra);
          expect(shown.map(({link}) => link)).toEqual([HASH]);
        },
      );

      describe('a payment that is done', () => {
        const setReceipt = status => {
          for (const url of [PROXY_URL, FREE_1]) {
            providers[url].getTransactionReceipt = jest.fn(async () => ({
              status,
            }));
          }
        };

        // Missing, it would look as if nothing was sent, and be paid again.
        it.each(
          LISTS.flatMap(([method, extra]) => [
            [method, 'does not answer', extra, async () => undefined],
            [
              method,
              'fails',
              extra,
              async () => {
                throw new Error('explorer down');
              },
            ],
            [
              method,
              'sends a row that cannot be read',
              extra,
              async () => ({data: [historyRow({value: 'not a number'})]}),
            ],
          ]),
        )(
          '%s shows it as done while the explorer %s',
          async (method, _, extra, getTransactions) => {
            setReceipt(1);
            mockEvmServices.ethereum = {getTransactions};
            const shown = await readUnread(method, extra);
            expect(shown).toHaveLength(1);
            expect(shown[0]).toMatchObject({
              link: HASH,
              status: 'SUCCESS',
              to: TO,
              amount: '1000',
              date: 'd1',
            });
            // Nothing left to speed up or cancel.
            expect(shown[0].extraPendingTransactionData).toBeUndefined();
            expect(mockSavedPayments.map(({hash}) => hash)).toEqual([HASH]);
          },
        );

        it('shows a failed one as failed', async () => {
          setReceipt(0);
          mockEvmServices.ethereum = {getTransactions: async () => undefined};
          const shown = await readUnread('getTransactions', {});
          expect(shown.map(({status}) => status)).toEqual(['FAIL']);
        });

        it.each(LISTS)(
          '%s shows it once and forgets it when the history lists it',
          async (method, extra) => {
            setReceipt(1);
            mockEvmServices.ethereum = {
              getTransactions: async () => ({
                data: [historyRow({hash: HASH, from: FROM, to: TO})],
              }),
            };
            const shown = await readHistory(method, extra);
            expect(shown.map(({link}) => link)).toEqual([HASH]);
            expect(mockSavedPayments).toEqual([]);
          },
        );
      });

      it('keeps it when a node says an older one is done', async () => {
        for (const url of [PROXY_URL, FREE_1]) {
          providers[url].getTransactionReceipt = jest.fn(async () => {
            sendAnother();
            return {status: 1};
          });
        }
        mockEvmServices.ethereum = {getTransactions: async () => ({data: []})};
        await readHistory('getTransactions', {});
        expect(mockSavedPayments).toEqual([NEW_PAYMENT]);
      });
    });

    // An explorer lists a token transfer only when it happened, the newest ones
    // with no confirmations yet.
    it.each(['0', '1', undefined])(
      'shows a token payment with %s confirmations as done',
      async confirmations => {
        mockEvmServices.ethereum = {
          getTransactions: async () => ({data: [historyRow({confirmations})]}),
        };
        const [row] = await loadChain().chain.getTokenTransactions({
          address: FROM,
          key: 'key',
          pendingTransactions: [],
          ...LISTS[1][1],
        });
        expect(row).toMatchObject({link: OTHER_HASH, status: 'SUCCESS'});
      },
    );

    it('keeps a token payment when a token reports an empty transfer in the name of the wallet', async () => {
      expect(
        await pendingLinks('getTokenTransactions', LISTS[1][1], [
          historyRow({from: FROM, to: OTHER, value: '0'}),
        ]),
      ).toEqual([HASH]);
    });
  });

  describe('Speed up and Cancel fee', () => {
    const GWEI = 10n ** 9n;
    const TOKEN_DATA = `0xa9059cbb${'0'.repeat(24)}${TO.slice(2)}${'0'.repeat(
      63,
    )}1`;
    const setNode = () => {
      for (const url of [PROXY_URL, FREE_1]) {
        Object.assign(providers[url], {
          // A Cancel sends nothing to the wallet itself; a Speed up sends
          // the token transfer again.
          estimateGas: jest.fn(async call =>
            call.data === '0x' ? 21000n : 60000n,
          ),
          // The market fell after the payment was sent at 100 gwei.
          getFeeData: jest.fn(async () => ({
            gasPrice: 10n * GWEI,
            maxFeePerGas: 12n * GWEI,
            maxPriorityFeePerGas: GWEI,
          })),
          getTransaction: jest.fn(async () =>
            nodeCopy({
              to: OTHER,
              value: 0n,
              data: TOKEN_DATA,
              maxFeePerGas: 100n * GWEI,
              maxPriorityFeePerGas: 2n * GWEI,
            }),
          ),
        });
      }
    };
    const payment = {
      from: FROM,
      to: OTHER,
      value: '0',
      data: TOKEN_DATA,
      nonce: 7,
      pendingTxHash: HASH,
    };
    const signedCap = () => {
      const signed = walletCalls.sign[0];
      return `formatted:${
        BigInt(signed.gasLimit) * BigInt(signed.maxFeePerGas)
      }`;
    };

    it.each([
      ['Speed up', false, 60000n],
      ['Cancel', true, 21000n],
    ])(
      'quotes for a %s the most the signed replacement can cost',
      async (_, isCancelTransaction, gasLimit) => {
        setNode();
        const {chain} = loadChain();
        const quote = await chain.getEstimateFeeForPendingTransaction({
          fromAddress: payment.from,
          toAddress: payment.to,
          value: payment.value,
          data: payment.data,
          nonce: payment.nonce,
          pendingTxHash: payment.pendingTxHash,
          isCancelTransaction,
        });
        if (isCancelTransaction) {
          await chain.cancelTransaction({...payment, privateKey: '0xkey'});
        } else {
          await chain.accelerateTransaction({...payment, privateKey: '0xkey'});
        }
        // 12.5 % over the original 100 gwei, not twice the market.
        const cap = gasLimit * 112500000000n;
        expect(quote.fee).toBe(`formatted:${cap}`);
        expect(signedCap()).toBe(quote.fee);
        expect(walletCalls.sign[0]).toMatchObject(
          isCancelTransaction
            ? {to: FROM, data: '0x'}
            : {to: OTHER, data: TOKEN_DATA},
        );
      },
    );

    describe('on a rollup', () => {
      beforeEach(() => {
        mockLayer2 = true;
        mockGetL1Fee.mockResolvedValue(4000n);
      });
      afterEach(() => {
        mockLayer2 = false;
        mockGetL1Fee.mockReset();
      });

      it.each([
        ['Speed up', false, 60000n, TOKEN_DATA],
        ['Cancel', true, 21000n, '0x'],
      ])(
        'adds the L1 data fee for a %s to the signed cap, and signs the same fields',
        async (_, isCancelTransaction, gasLimit, data) => {
          setNode();
          const {chain} = loadChain();
          const quote = await chain.getEstimateFeeForPendingTransaction({
            fromAddress: payment.from,
            toAddress: payment.to,
            value: payment.value,
            data: payment.data,
            nonce: payment.nonce,
            pendingTxHash: payment.pendingTxHash,
            isCancelTransaction,
            additionalL1FeePercentage: 25,
          });
          // The oracle priced the bytes of the replacement itself.
          expect(JSON.parse(mockGetL1Fee.mock.calls[0][0])).toEqual({
            to: isCancelTransaction ? FROM : OTHER,
            data,
          });
          const cap = gasLimit * 112500000000n;
          // 4000 wei of L1 data fee, plus the 25 % margin.
          expect(quote.fee).toBe(`formatted:${cap + 5000n}`);
          if (isCancelTransaction) {
            await chain.cancelTransaction({...payment, privateKey: '0xkey'});
          } else {
            await chain.accelerateTransaction({
              ...payment,
              privateKey: '0xkey',
            });
          }
          expect(signedCap()).toBe(`formatted:${cap}`);
        },
      );
    });

    // The quote is what the user agreed to; the replacement is built again
    // when it is signed.
    describe('signing within the quote', () => {
      const setMarket = maxFeePerGas => {
        for (const url of [PROXY_URL, FREE_1]) {
          providers[url].getFeeData = jest.fn(async () => ({
            gasPrice: maxFeePerGas,
            maxFeePerGas,
            maxPriorityFeePerGas: GWEI,
          }));
        }
      };
      const quoteThenSign = async (
        isCancelTransaction,
        beforeSigning,
        beforeQuote = () => {},
        chainName = 'ethereum',
      ) => {
        setNode();
        beforeQuote();
        const {chain} = loadChain(chainName);
        const quote = await chain.getEstimateFeeForPendingTransaction({
          fromAddress: payment.from,
          toAddress: payment.to,
          value: payment.value,
          data: payment.data,
          nonce: payment.nonce,
          pendingTxHash: payment.pendingTxHash,
          isCancelTransaction,
        });
        beforeSigning();
        const sign = isCancelTransaction
          ? chain.cancelTransaction
          : chain.accelerateTransaction;
        const result = await sign({
          ...payment,
          privateKey: '0xkey',
          quoted: quote.quoted,
        }).catch(e => e);
        return {quote, result};
      };
      const broadcasts = () =>
        providers[PROXY_URL].broadcastTransaction.mock.calls.length +
        providers[FREE_1].broadcastTransaction.mock.calls.length;

      it.each([
        ['Speed up', false],
        ['Cancel', true],
      ])(
        'signs nothing for a %s whose fee cap went up since the quote',
        async (_, isCancelTransaction) => {
          const {result} = await quoteThenSign(isCancelTransaction, () =>
            setMarket(200n * GWEI),
          );
          expect(result).toMatchObject({
            userTitle: 'Transaction not sent',
            message:
              'The network fee went up. Check the new fee and try again.',
          });
          expect(walletCalls.sign).toHaveLength(0);
          expect(broadcasts()).toBe(0);
        },
      );

      // Quoted at twice the 74.5 gwei base fee plus the tip.
      it.each([
        ['Speed up', false, 60000n],
        ['Cancel', true, 21000n],
      ])(
        'signs a %s at the quoted cap while that still covers the base fee',
        async (_, isCancelTransaction, gasLimit) => {
          const {result, quote} = await quoteThenSign(
            isCancelTransaction,
            // The base fee went up 28 %, to 95.5 gwei.
            () => setMarket(192n * GWEI),
            () => setMarket(150n * GWEI),
          );
          expect(result).toEqual({hash: HASH});
          expect(walletCalls.sign[0]).toMatchObject({
            gasLimit,
            maxFeePerGas: 150n * GWEI,
          });
          expect(signedCap()).toBe(quote.fee);
        },
      );

      it('signs nothing once the next block could cost more than the quoted cap', async () => {
        // A base fee of 134.5 gwei can be 151 gwei in the next block.
        const {result} = await quoteThenSign(
          false,
          () => setMarket(270n * GWEI),
          () => setMarket(150n * GWEI),
        );
        expect(result.userTitle).toBe('Transaction not sent');
        expect(walletCalls.sign).toHaveLength(0);
      });

      it('signs nothing below what replaces the pending payment', async () => {
        const {result} = await quoteThenSign(false, () => {
          for (const url of [PROXY_URL, FREE_1]) {
            providers[url].getTransaction = jest.fn(async () =>
              nodeCopy({
                maxFeePerGas: 120n * GWEI,
                maxPriorityFeePerGas: 2n * GWEI,
              }),
            );
          }
        });
        expect(result.userTitle).toBe('Transaction not sent');
        expect(walletCalls.sign).toHaveLength(0);
      });

      // Arbitrum counts its L1 cost as gas, so its estimate moves.
      it.each([
        ['a little', 63000n, true],
        ['a lot', 67000n, false],
      ])(
        'on Arbitrum, when the gas estimate went up %s',
        async (_, estimate, isSigned) => {
          const {result, quote} = await quoteThenSign(
            false,
            () => {
              for (const url of [PROXY_URL, FREE_1]) {
                providers[url].estimateGas = jest.fn(async () => estimate);
              }
            },
            undefined,
            'arbitrum',
          );
          expect(quote.quoted.gasLimit).toBe('66000');
          expect(quote.fee).toBe(`formatted:${66000n * 112500000000n}`);
          if (isSigned) {
            expect(result).toEqual({hash: HASH});
            expect(signedCap()).toBe(quote.fee);
          } else {
            expect(result.userTitle).toBe('Transaction not sent');
            expect(walletCalls.sign).toHaveLength(0);
          }
        },
      );

      it('signs nothing when the replacement now needs more gas', async () => {
        const {result} = await quoteThenSign(false, () => {
          for (const url of [PROXY_URL, FREE_1]) {
            providers[url].estimateGas = jest.fn(async () => 65000n);
          }
        });
        expect(result.userTitle).toBe('Transaction not sent');
        expect(walletCalls.sign).toHaveLength(0);
      });

      it('signs the quoted gas limit and cap when the fee fell since', async () => {
        const {result, quote} = await quoteThenSign(
          false,
          () => setMarket(12n * GWEI),
          () => setMarket(150n * GWEI),
        );
        expect(result).toEqual({hash: HASH});
        // Quoted at the 150 gwei market; signed at it, not at the 112.5 gwei
        // the replacement would be built with now.
        expect(quote.quoted).toMatchObject({
          gasLimit: '60000',
          maxFeePerGas: '150000000000',
        });
        expect(walletCalls.sign[0]).toMatchObject({
          gasLimit: 60000n,
          maxFeePerGas: 150000000000n,
          maxPriorityFeePerGas: 2250000000n,
        });
        expect(signedCap()).toBe(quote.fee);
      });
    });
  });
});
