/**
 * The answers of the four Bitcoin-type servers: each coin gets its own
 * transaction, and a payment made together with strangers shows only what moved
 * for this wallet.
 *
 *   npx jest dok-wallet-blockchain-networks/service/bitcoinFork/providers.test.js
 */
import {BlockChair} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockChair';
import {BlockCypher} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockCypher';
import {BlockDaemon} from 'dok-wallet-blockchain-networks/service/bitcoinFork/blockDaemon';
import {Cipherscan} from 'dok-wallet-blockchain-networks/service/bitcoinFork/cipherscan';
import {Mempool} from 'dok-wallet-blockchain-networks/service/bitcoinFork/mempool';

const mockApi = {};
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair',
  () => ({BlockChairAPI: {get: (...args) => mockApi.blockChair(...args)}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/blockCypher',
  () => ({BlockCypherAPI: {get: (...args) => mockApi.blockCypher(...args)}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/BlockDaemon',
  () => ({BlockDaemonAPI: {get: (...args) => mockApi.blockDaemon(...args)}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/cipherscan',
  () => ({CipherscanAPI: {get: (...args) => mockApi.cipherscan(...args)}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/litecoinSpace',
  () => ({LitecoinSpaceAPI: {get: (...args) => mockApi.mempool(...args)}}),
);
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/bitcoinMempool',
  () => ({BitcoinMempoolAPI: {get: (...args) => mockApi.mempool(...args)}}),
);
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
}));

const T1 = 'aa'.repeat(32);
const T2 = 'bb'.repeat(32);
const ME = 'DMe';
const coin = (txid, vout, value) => ({txid, vout, value, fromAddress: ME});
// Two coins of one transaction, and one of another.
const COINS = [coin(T1, 0, 100), coin(T1, 1, 200), coin(T2, 0, 300)];
const VALUES = {[T1]: [100, 200], [T2]: [300]};
const txidIn = url => (url.includes(T1) ? T1 : T2);
const byCoin = rows =>
  Object.fromEntries(
    rows.map(({txid, vout, ...rest}) => [`${txid.slice(0, 2)}:${vout}`, rest]),
  );

beforeEach(() => {
  ['error', 'warn'].forEach(method =>
    jest.spyOn(console, method).mockImplementation(() => {}),
  );
});
afterEach(() => {
  console.error.mockRestore();
  console.warn.mockRestore();
});

describe('the coins of a payment', () => {
  const details = {
    blockChair: () => {
      mockApi.blockChair = jest.fn(async url =>
        url.includes('/raw/')
          ? {
              data: {
                data: {
                  [txidIn(url)]: {raw_transaction: `hex-${txidIn(url)[0]}`},
                },
              },
            }
          : {
              // Each transaction comes once, however often it was asked for.
              data: {
                data: Object.fromEntries(
                  Object.entries(VALUES).map(([txid, values]) => [
                    txid,
                    {
                      outputs: values.map((value, index) => ({
                        transaction_hash: txid,
                        index,
                        value,
                        recipient: ME,
                        type: 'pubkeyhash',
                      })),
                    },
                  ]),
                ),
              },
            },
      );
      return BlockChair;
    },
    blockCypher: () => {
      mockApi.blockCypher = jest.fn(async url => ({
        data: {
          hash: txidIn(url),
          ...(url.includes('includeHex') && {hex: `hex-${txidIn(url)[0]}`}),
          outputs: VALUES[txidIn(url)].map(value => ({
            value,
            addresses: [ME],
            script_type: 'pay-to-pubkey-hash',
          })),
        },
      }));
      return BlockCypher;
    },
    blockDaemon: () => {
      mockApi.blockDaemon = jest.fn(async () => ({
        data: {
          data: COINS.map(({txid, vout, value}) => ({
            value,
            mined: {
              tx_id: txid,
              index: vout,
              meta: {script_type: 'pubkeyhash'},
            },
          })),
        },
      }));
      mockApi.mempool = jest.fn(async url => ({data: `hex-${txidIn(url)[0]}`}));
      return BlockDaemon;
    },
    mempool: () => {
      mockApi.mempool = jest.fn(async url => ({
        data: url.endsWith('/hex')
          ? `hex-${txidIn(url)[0]}`
          : {
              txid: txidIn(url),
              vout: VALUES[txidIn(url)].map(value => ({
                value,
                scriptpubkey_address: ME,
                scriptpubkey_type: 'p2pkh',
              })),
            },
      }));
      return Mempool;
    },
  };

  it.each(Object.keys(details))(
    '%s: every coin gets the bytes of its own transaction',
    async name => {
      const {data} = await details[name]().fetchTransactionDetails({
        chain: 'ltc',
        transactionData: COINS,
        address: ME,
      });
      expect(byCoin(data)).toEqual({
        'aa:0': {value: 100, txhash: 'hex-a'},
        'aa:1': {value: 200, txhash: 'hex-a'},
        'bb:0': {value: 300, txhash: 'hex-b'},
      });
    },
  );

  it('blockChair: takes the output of that number, not another one of the same value', async () => {
    mockApi.blockChair = jest.fn(async () => ({
      data: {
        data: {
          [T1]: {
            outputs: [0, 1].map(index => ({
              transaction_hash: T1,
              index,
              value: 100,
              recipient: ME,
              type: 'witness_v0_keyhash',
              script_hex: `script-${index}`,
            })),
          },
        },
      },
    }));
    const {data} = await BlockChair.fetchTransactionDetails({
      chain: 'ltc',
      transactionData: [coin(T1, 1, 100)],
    });
    expect(data).toEqual([
      {txid: T1, vout: 1, value: 100, scriptpubkey: 'script-1'},
    ]);
  });
});

describe('the history', () => {
  const MINE = 'DMine';
  const CHANGE = 'DMyChange';
  const wallet = [MINE, CHANGE];
  // {inputs, outputs}: [address, value]
  const read = {
    blockChair: async ({inputs, outputs}) => {
      const shape = list =>
        list.map(([recipient, value]) => ({recipient, value}));
      mockApi.blockChair = jest.fn(async () => ({
        data: {
          data: {
            [T1]: {
              transaction: {
                hash: T1,
                fee: 10,
                block_id: 5,
                time: '2026-12-26 18:30:00',
              },
              inputs: shape(inputs),
              outputs: shape(outputs),
            },
          },
        },
      }));
      return BlockChair;
    },
    blockCypher: async ({inputs, outputs}) => {
      mockApi.blockCypher = jest.fn(async () => ({
        data: {
          hash: T1,
          fees: 10,
          confirmed: 'yes',
          received: '2026-12-26T18:30:00Z',
          inputs: inputs.map(([address, value]) => ({
            addresses: [address],
            output_value: value,
          })),
          outputs: outputs.map(([address, value]) => ({
            addresses: [address],
            value,
          })),
        },
      }));
      return BlockCypher;
    },
    blockDaemon: async ({inputs, outputs}) => {
      mockApi.blockDaemon = jest.fn(async () => ({
        data: {
          id: T1,
          date: Date.UTC(2026, 11, 26, 18, 30) / 1000,
          status: 'completed',
          events: [
            {type: 'fee', amount: 10},
            ...inputs.map(([source, amount]) => ({
              type: 'utxo_input',
              source,
              amount,
            })),
            ...outputs.map(([destination, amount]) => ({
              type: 'utxo_output',
              destination,
              amount,
            })),
          ],
        },
      }));
      return BlockDaemon;
    },
    mempool: async ({inputs, outputs}) => {
      const shape = list =>
        list.map(([scriptpubkey_address, value]) => ({
          scriptpubkey_address,
          value,
        }));
      mockApi.mempool = jest.fn(async url => ({
        data: url.includes('/tip/')
          ? '7'
          : {
              txid: T1,
              fee: 10,
              status: {
                confirmed: true,
                block_height: 5,
                block_time: Date.UTC(2026, 11, 26, 18, 30) / 1000,
              },
              vin: shape(inputs).map(prevout => ({prevout})),
              vout: shape(outputs),
            },
      }));
      return Mempool;
    },
  };

  const cases = [
    [
      'a normal payment',
      {
        inputs: [[MINE, 1000]],
        outputs: [
          ['DShop', 600],
          [CHANGE, 390],
        ],
      },
      {amount: '600', from: MINE, to: 'DShop'},
    ],
    [
      'money that came in',
      {
        inputs: [['DFriend', 1000]],
        outputs: [
          [MINE, 700],
          ['DFriend2', 290],
        ],
      },
      {amount: '700', from: 'DFriend', to: MINE},
    ],
    [
      'a payment made together with a stranger',
      {
        inputs: [
          [MINE, 1000],
          ['DStranger', 90000],
        ],
        outputs: [
          ['DStranger2', 89000],
          ['DShop', 1200],
          [CHANGE, 790],
        ],
      },
      {amount: '210', from: MINE},
    ],
    [
      'a payment to me to which I added a coin of my own',
      {
        inputs: [
          ['DFriend', 5000],
          [MINE, 1000],
        ],
        outputs: [
          [CHANGE, 3000],
          ['DFriend2', 2990],
        ],
      },
      {amount: '2000', from: 'DFriend', to: CHANGE},
    ],
  ];
  describe.each(Object.keys(read))('%s', name => {
    it.each(cases)('%s', async (_, transaction, expected) => {
      const provider = await read[name](transaction);
      const result = await provider.getTransaction({
        chain: 'ltc',
        transactionId: T1,
        address: MINE,
        derive_addresses: wallet,
      });
      expect(result).toMatchObject(expected);
      // Blockchair writes UTC without saying so.
      expect(result.timestamp.toISOString()).toBe('2026-12-26T18:30:00.000Z');
    });
  });
});

describe('what an address holds and moved', () => {
  const SERVERS = {
    mempool: [Mempool, 'ltc'],
    cipherscan: [Cipherscan, 'zec'],
    blockCypher: [BlockCypher, 'ltc'],
    blockDaemon: [BlockDaemon, 'ltc'],
    blockChair: [BlockChair, 'ltc'],
    'blockChair for Zcash': [BlockChair, 'zec'],
  };
  const answerWith = data =>
    Object.keys(SERVERS).forEach(name => {
      mockApi[name] = jest.fn(async () => ({status: 200, data}));
    });

  it.each([
    ['mempool', []],
    ['cipherscan', {balance: 0, transactions: []}],
    ['blockCypher', {n_tx: 0, final_n_tx: 0}],
    ['blockCypher', {txs: []}],
    ['blockDaemon', {total: 0}],
    ['blockDaemon', {total: 0, data: []}],
    ['blockChair', {data: {set: {transaction_count: 0}, transactions: []}}],
    ['blockChair', {data: {set: {transaction_count: 0}}}],
    ['blockChair for Zcash', {data: {[ME]: {address: {balance: 0}}}}],
  ])('%s: a new address has an empty history', async (name, data) => {
    answerWith(data);
    const [server, chain] = SERVERS[name];
    expect(await server.getTransactions({chain, address: ME})).toEqual([]);
  });

  it.each(
    Object.keys(SERVERS).flatMap(name =>
      ['<html></html>', {error: 'busy'}, {data: {}}, {data: null}, null].map(
        data => [name, data],
      ),
    ),
  )('%s: %j is no empty history', async (name, data) => {
    answerWith(data);
    const [server, chain] = SERVERS[name];
    await expect(
      server.getTransactions({chain, address: ME}),
    ).rejects.toThrow();
  });

  it.each(['mempool', 'cipherscan'])(
    '%s: only a number is a balance',
    async name => {
      const [{getBalance}, chain] = SERVERS[name];
      const read = () => getBalance({chain, address: ME});
      answerWith({
        balance: 0,
        chain_stats: {funded_txo_sum: 0, spent_txo_sum: 0},
      });
      expect(await read()).toBe('0');
      for (const data of ['<html></html>', {error: 'busy'}, {}, null]) {
        answerWith(data);
        await expect(read()).rejects.toThrow('could not be read');
      }
    },
  );
});
