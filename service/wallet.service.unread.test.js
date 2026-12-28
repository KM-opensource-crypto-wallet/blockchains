/**
 * A refresh without an answer: what was known last stays and is marked, it
 * never becomes 0 or an empty history.
 *
 *   npx jest dok-wallet-blockchain-networks/service/wallet.service.unread.test.js
 */
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getCoinSnapshot} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {NO_PRICES} from 'dok-wallet-blockchain-networks/service/coinMarketCap';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
}));

const row = (link, status = 'SUCCESS', date = '2026-12-01') => ({
  link,
  status,
  date,
  amount: '1.0',
});
const eth = {
  _id: 'eth',
  type: 'coin',
  chain_name: 'ethereum',
  symbol: 'ETH',
  address: '0xMe',
  decimal: 18,
  totalAmount: '2.0',
  currencyRate: 3000,
  isDelegationAvailable: true,
  transactions: [row('old'), row('waiting', 'PENDING')],
};
const state = {
  wallets: {allWallets: [], currentWalletClientId: 'w1'},
  currency: {},
  settings: {},
};
const fail = async () => {
  throw new Error('No node answered');
};
const refresh = async (
  nativeCoin,
  {coin = eth, prices = {ETH: 3100}, fetchTransactions = true} = {},
) => {
  getCoin.mockResolvedValue({
    address: coin.address,
    getBalance: async () => '5000000000000000000',
    getTransactions: async () => [],
    ...nativeCoin,
  });
  return getCoinSnapshot(
    state,
    coin,
    {clientId: 'w1'},
    prices,
    false,
    fetchTransactions,
  );
};

describe('the balance', () => {
  it('stays without an answer, in new prices', async () => {
    expect(await refresh({getBalance: fail})).toMatchObject({
      isBalanceUnread: true,
      totalAmount: '2.0',
      totalCourse: '6200.00',
    });
  });

  it('is 0 when the network says so', async () => {
    const coin = await refresh(
      {getBalance: async () => '0'},
      {coin: {...eth, isBalanceUnread: true}},
    );
    expect(coin.isBalanceUnread).toBe(false);
    expect(Number(coin.totalAmount)).toBe(0);
  });

  it('keeps the addresses of a Bitcoin coin', async () => {
    // After an update of the app the list has the new addresses too.
    const deriveAddresses = [{address: 'bc1', balance: '7'}];
    const withNew = [...deriveAddresses, {address: 'bc2'}];
    const coin = await refresh(
      {getBalance: fail, deriveAddresses: withNew},
      {
        coin: {
          ...eth,
          chain_name: 'bitcoin',
          symbol: 'BTC',
          decimal: 8,
          deriveAddresses,
        },
      },
    );
    expect(coin).toMatchObject({
      deriveAddresses: withNew,
      totalAmount: '2.0',
    });
  });
});

describe('the history', () => {
  it('stays without an answer', async () => {
    expect(await refresh({getTransactions: fail})).toMatchObject({
      isHistoryUnread: true,
      transactions: eth.transactions,
      isBalanceUnread: false,
    });
  });

  it('that stays has the values of today', async () => {
    const coin = await refresh({getTransactions: fail});
    expect(coin.transactions[0]).toMatchObject({
      amount: '1.0',
      totalCourse: '3100.00',
    });
  });

  it('stays, with the payments of the wallet as they are now', async () => {
    const savedPayments = [
      {
        ...row('waiting', 'SUCCESS', '2026-12-02'),
        amount: '1000000000000000000',
      },
      {...row('new', 'PENDING', '2026-12-03'), amount: '3000000000000000000'},
    ];
    const coin = await refresh({
      getTransactions: async () => {
        throw Object.assign(new Error('No node answered'), {savedPayments});
      },
    });
    expect(
      coin.transactions.map(({link, status, amount}) => [link, status, amount]),
    ).toEqual([
      ['new', 'PENDING', '3.0'],
      ['waiting', 'SUCCESS', '1.0'],
      ['old', 'SUCCESS', '1.0'],
    ]);
  });

  it('keeps the row of a waiting payment only while no node gives an answer', async () => {
    const links = async unreadHashes => {
      const coin = await refresh({
        getTransactions: async () => {
          throw Object.assign(new Error('The history could not be read'), {
            savedPayments: [],
            unreadHashes,
          });
        },
      });
      return coin.transactions.map(({link, status}) => `${link} ${status}`);
    };
    expect(await links(['waiting'])).toEqual([
      'old SUCCESS',
      'waiting PENDING',
    ]);
    // A node says that it does not know it: replaced or dropped.
    expect(await links([])).toEqual(['old SUCCESS']);
    expect(await links(undefined)).toEqual(['old SUCCESS']);
  });

  it('is empty when the network says so', async () => {
    const coin = await refresh({}, {coin: {...eth, isHistoryUnread: true}});
    expect(coin).toMatchObject({transactions: [], isHistoryUnread: false});
  });

  it('is left alone when it was not asked for', async () => {
    const coin = await refresh(
      {getTransactions: fail},
      {fetchTransactions: false},
    );
    expect(coin).toMatchObject({
      transactions: eth.transactions,
      isHistoryUnread: false,
    });
  });
});

describe('the price', () => {
  it('stays, marked as old, when no price could be read', async () => {
    const coin = await refresh({}, {prices: NO_PRICES});
    expect(coin).toMatchObject({
      currencyRate: 3000,
      totalCourse: '15000.00',
      isPriceUnread: true,
    });
  });

  it('is marked when none is known', async () => {
    const coin = await refresh(
      {},
      {prices: NO_PRICES, coin: {...eth, currencyRate: undefined}},
    );
    expect(coin).toMatchObject({currencyRate: 0, isPriceUnread: true});
  });

  it('is 0 for a coin the server has no price of', async () => {
    const coin = await refresh({}, {prices: {}});
    expect(coin).toMatchObject({currencyRate: 0, isPriceUnread: false});
  });
});

describe('one step that fails', () => {
  const saved = {
    ...eth,
    UTXOs: [{txid: 'known'}],
    listOfUnClaimedDeposits: [{txid: 'known'}],
  };
  const refreshAll = nativeCoin => {
    getCoin.mockResolvedValue({
      address: '0xMe',
      getBalance: async () => '5000000000000000000',
      checkDelegation: async () => ({isDelegated: false}),
      ...nativeCoin,
    });
    return (chain_name, ...asked) =>
      getCoinSnapshot(
        state,
        {...saved, chain_name},
        {clientId: 'w1'},
        {ETH: 1},
        false,
        false,
        false,
        ...asked,
      );
  };

  it.each([
    [
      'the coins to spend',
      'bitcoin',
      {getUTXOs: fail, getBalance: async () => ({totalBalance: '5'})},
      [true],
      {UTXOs: saved.UTXOs, isUTXOsUnread: true},
    ],
    [
      'the waiting deposits',
      'bitcoin_lightning',
      {unClaimedOnChainDeposit: fail},
      [false, true],
      {listOfUnClaimedDeposits: saved.listOfUnClaimedDeposits},
    ],
    [
      'one payment',
      'ethereum',
      {getTransaction: fail},
      [false, false, '0xhash'],
      {},
    ],
    [
      'the delegation',
      'ethereum',
      {checkDelegation: fail},
      [false, false, null, true],
      {isDelegationAvailable: true},
    ],
    [
      'the minimum balance',
      'ripple',
      {
        getMinimumBalance: () => {
          throw new Error('down');
        },
      },
      [],
      {},
    ],
  ])(
    'never costs the balance: %s',
    async (_, chain, nativeCoin, asked, kept) => {
      const coin = await refreshAll(nativeCoin)(chain, ...asked);
      expect(coin).toMatchObject({isBalanceUnread: false, ...kept});
      expect(Number(coin.totalAmount)).not.toBe(2);
    },
  );
});

it('keeps the known delegation when it was not asked for', async () => {
  expect((await refresh({})).isDelegationAvailable).toBe(true);
});

it('two tokens with one symbol each get their own waiting payments', async () => {
  const saved = [
    {hash: '0x1', contractAddress: '0xAAA'},
    {hash: '0x2', contractAddress: '0xBBB'},
    {hash: '0x3', contractAddress: null},
    // Saved by an older version.
    {hash: '0x4'},
  ];
  const asked = async contractAddress => {
    const getTransactions = jest.fn(async () => []);
    getCoin.mockResolvedValue({
      address: '0xMe',
      getBalance: async () => '0',
      getTransactions,
    });
    await getCoinSnapshot(
      {
        ...state,
        wallets: {
          ...state.wallets,
          pendingTransactions: {ethereum_USDX_0xMe: saved},
        },
      },
      {...eth, symbol: 'USDX', contractAddress},
      {clientId: 'w1'},
      {},
      false,
      true,
    );
    return getTransactions.mock.lastCall[0].pendingTransactions.map(
      item => item.hash,
    );
  };
  expect(await asked('0xaaa')).toEqual(['0x1', '0x4']);
  expect(await asked('0xbbb')).toEqual(['0x2', '0x4']);
  expect(await asked(undefined)).toEqual(['0x3', '0x4']);
});
