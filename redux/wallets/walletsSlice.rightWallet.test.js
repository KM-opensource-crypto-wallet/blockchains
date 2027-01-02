/**
 * A coin that is being added belongs to the wallet it was started in, also
 * when another wallet is opened, sorted, hidden or changed meanwhile.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.rightWallet.test.js
 */
jest.mock('utils/toast', () => ({showToast: jest.fn(() => 'toast')}));
jest.mock('utils/navigation', () => ({
  MainNavigation: {getCurrentRouteName: jest.fn(), navigate: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(hash => hash),
}));
jest.mock('myWallet/wallet.service', () => ({
  addCustomDeriveAddressToWallet: jest.fn(),
  addDeriveAddresses: jest.fn(),
  generateMnemonics: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCoinByChainAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  registerUserAPI: jest.fn(() => Promise.resolve()),
  reportExchangeTransactionHash: jest.fn(() => Promise.resolve()),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
  getPaymentIdsWithDisplayedReminders: jest.fn(async () => []),
  reconcileScheduledPaymentNotifications: jest.fn(),
}));

import {BIP32Factory} from 'bip32';
import {mnemonicToSeedSync} from 'bip39';
import * as ecc from '@bitcoinerlab/secp256k1';
import {configureStore} from '@reduxjs/toolkit';
import {
  addCoinGroup,
  addCoinsToWallet,
  addCustomDeriveAddress,
  addEVMAndTronDeriveAddresses,
  addOrToggleCoinInWallet,
  addToken,
  clearWalletSecrets,
  deleteWallet,
  fetchTransactionByHash,
  hydrateWalletSecrets,
  rearrangeWallet,
  refreshCoins,
  refreshCurrentCoin,
  removeEVMDeriveAddresses,
  repairWalletContracts,
  resetCoinsToDefaultAddressForPrivacyMode,
  resetWallet,
  setCurrentWalletClientId,
  setWalletRevealed,
  syncCoinsWithServer,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {extractVaultPayload} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';
import {vaultUnlocked} from 'dok-wallet-blockchain-networks/redux/auth/authSlice';
import {settingsSlice} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {fetchCurrenciesAPI} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  addCustomDeriveAddressToWallet,
  addDeriveAddresses,
} from 'myWallet/wallet.service';
import {getNetworkByChainName} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';
import {showToast} from 'utils/toast';

const bip32 = BIP32Factory(ecc);

const ETH = {
  _id: 'eth',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  symbol: 'ETH',
  type: 'coin',
  decimal: 18,
  name: 'Ethereum',
};
const USDT = {
  _id: 'usdt',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  symbol: 'USDT',
  type: 'token',
  decimal: 6,
  contractAddress: '0xdac1',
  name: 'Tether',
};
const DAI = {...USDT, _id: 'dai', symbol: 'DAI', contractAddress: '0xda1'};

const own = (owner, coin, extra) => ({
  ...coin,
  isInWallet: true,
  address: `0x${owner}`,
  privateKey: `key of ${owner}`,
  ...extra,
});
const walletOf = (owner, coins = [], extra) => ({
  clientId: owner,
  walletName: owner,
  phrase: `phrase of ${owner}`,
  coins: [own(owner, ETH), ...coins],
  selectedCoin: 'eth',
  ...extra,
});

const makeStore = (wallets = [walletOf('A'), walletOf('B')]) =>
  configureStore({
    reducer: {
      wallets: walletsSlice.reducer,
      settings: settingsSlice.reducer,
      currency: (state = {allCoins: [], currencies: []}) => state,
      customRpc: (state = {customRpcList: {}}) => state,
    },
    middleware: gdm => gdm({serializableCheck: false, immutableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets: wallets,
        currentWalletClientId: 'A',
      },
    },
  });

const walletIn = (store, id) =>
  store.getState().wallets.allWallets.find(wallet => wallet.clientId === id);
const list = (store, id) =>
  walletIn(store, id).coins.map(
    coin =>
      `${coin.symbol}${coin.isInWallet ? '' : ' off'} ${coin.address} ${
        coin.privateKey
      }`,
  );

// The chain layer answers only once `go()` is called.
let go;
beforeEach(() => {
  jest.clearAllMocks();
  ['error', 'warn', 'log'].forEach(name =>
    jest.spyOn(console, name).mockImplementation(() => {}),
  );
  const answered = new Promise(resolve => {
    go = resolve;
  });
  getCoin.mockImplementation(async (phrase, coin, fee, wallet) => {
    await answered;
    return {
      address: `0x${wallet.walletName}`,
      privateKey: `key of ${wallet.walletName}`,
      deriveAddresses: coin?.deriveAddresses,
      getBalance: async () => '0',
      getTransactions: async () => [{txid: 'fetched', amount: '1'}],
      getTransaction: async () => ({hash: 'h', amount: '1'}),
    };
  });
});
afterEach(() => jest.restoreAllMocks());

describe('a coin that is still being added when another wallet is opened', () => {
  it.each([
    ['a token', () => addToken(USDT)],
    ['a coin switched on', () => addOrToggleCoinInWallet(USDT)],
    ['a group', () => addCoinGroup({_id: 'group', coins: [USDT]})],
  ])('%s stays in the wallet it was added to', async (_name, add) => {
    const store = makeStore();
    const adding = store.dispatch(add());
    store.dispatch(setCurrentWalletClientId('B'));
    go();
    await adding;
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
    expect(list(store, 'B')).toEqual(['ETH 0xB key of B']);
  });

  it.each([
    ['a token', () => addToken(USDT)],
    ['a coin switched on', () => addOrToggleCoinInWallet(USDT)],
    ['a group', () => addCoinGroup({_id: 'group', coins: [USDT]})],
  ])('%s is dropped when the wallet is gone or hidden', async (_name, add) => {
    const gone = makeStore();
    const adding = gone.dispatch(add());
    gone.dispatch(setCurrentWalletClientId('B'));
    gone.dispatch(deleteWallet('A'));

    const hidden = makeStore();
    const addingToHidden = hidden.dispatch(add());
    hidden.dispatch({
      type: 'wallets/setWalletHideSettings',
      payload: {clientId: 'A', secretCodeHash: 'h', secretCodeSalt: 's'},
    });
    go();
    await Promise.all([adding, addingToHidden]);
    expect(list(gone, 'B')).toEqual(['ETH 0xB key of B']);
    expect(list(hidden, 'A')).toEqual(['ETH 0xA key of A']);
    expect(list(hidden, 'B')).toEqual(['ETH 0xB key of B']);
  });

  it.each([
    ['a token', () => addToken({...USDT, _id: 'custom'})],
    ['a coin switched on', () => addOrToggleCoinInWallet(USDT)],
  ])('%s added twice at once is listed once', async (_name, add) => {
    const store = makeStore();
    const adding = [store.dispatch(add()), store.dispatch(add())];
    go();
    await Promise.all(adding);
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
  });

  it('switches a coin that is there already off and on', async () => {
    const store = makeStore([walletOf('A', [own('A', USDT)]), walletOf('B')]);
    await store.dispatch(addOrToggleCoinInWallet(USDT));
    expect(list(store, 'A')[1]).toBe('USDT off 0xA key of A');
    await store.dispatch(addOrToggleCoinInWallet(USDT));
    expect(list(store, 'A')[1]).toBe('USDT 0xA key of A');
  });

  it('shows a fetched transaction in the wallet it is of', async () => {
    const store = makeStore();
    const fetching = store.dispatch(fetchTransactionByHash({txHash: 'h'}));
    store.dispatch(setCurrentWalletClientId('B'));
    go();
    await fetching;
    expect(walletIn(store, 'A').coins[0].recentTransaction).toBeDefined();
    expect(walletIn(store, 'B').coins[0].recentTransaction).toBeUndefined();
  });
});

describe('new coins of the catalogue', () => {
  const syncWith = coins =>
    fetchCurrenciesAPI.mockResolvedValue({data: {data: coins}});
  const started = () => new Promise(resolve => setTimeout(resolve, 5));

  it('go to the right wallets when these change places meanwhile', async () => {
    const store = makeStore();
    syncWith([ETH, USDT]);
    const syncing = store.dispatch(syncCoinsWithServer());
    await started();
    const [a, b] = store.getState().wallets.allWallets;
    store.dispatch(rearrangeWallet({allWallets: [b, a]}));
    go();
    await syncing;
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
    expect(list(store, 'B')).toEqual(['ETH 0xB key of B', 'USDT 0xB key of B']);
  });

  it('still arrive when a wallet was deleted, and once when added by hand', async () => {
    const store = makeStore([walletOf('A'), walletOf('B'), walletOf('C')]);
    syncWith([ETH, USDT]);
    const syncing = store.dispatch(syncCoinsWithServer());
    await started();
    store.dispatch(deleteWallet('B'));
    store.dispatch({
      type: 'wallets/addCoinsToWallet',
      payload: {clientId: 'A', coins: [own('A', USDT)]},
    });
    go();
    await syncing;
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
    expect(list(store, 'C')).toEqual(['ETH 0xC key of C', 'USDT 0xC key of C']);
  });

  it('are not made for a hidden wallet, whose keys are not in memory', async () => {
    const store = makeStore([
      walletOf('A'),
      walletOf('B', [], {hideSettings: {isHidden: true}, phrase: undefined}),
    ]);
    syncWith([ETH, USDT]);
    go();
    await store.dispatch(syncCoinsWithServer());
    expect(list(store, 'A')).toHaveLength(2);
    expect(list(store, 'B')).toHaveLength(1);
    expect(getCoin.mock.calls.map(call => call[3].clientId)).toEqual(['A']);
  });

  it('arrive when another wallet has lost its keys', async () => {
    const store = makeStore([
      walletOf('A'),
      walletOf('B', [], {phrase: undefined}),
    ]);
    syncWith([ETH, USDT]);
    go();
    await store.dispatch(syncCoinsWithServer()).unwrap();
    expect(list(store, 'A')).toHaveLength(2);
    expect(getCoin.mock.calls.map(call => call[3].clientId)).toEqual(['A']);
  });

  it('do not switch on a coin the server has renamed', async () => {
    const MATIC = {...ETH, _id: 'pol', chain_name: 'polygon', symbol: 'MATIC'};
    const store = makeStore([
      walletOf('A', [own('A', MATIC, {isInWallet: false})]),
    ]);
    syncWith([ETH, {...MATIC, symbol: 'POL'}]);
    go();
    await store.dispatch(syncCoinsWithServer());
    const [, coin, ...others] = walletIn(store, 'A').coins;
    expect(coin).toMatchObject({_id: 'pol', isInWallet: false});
    expect(others).toEqual([]);
  });
});

it('a group switches on its own coins only', async () => {
  const store = makeStore([
    walletOf('A', [
      own('A', DAI, {isInWallet: false}),
      own('A', USDT, {isInWallet: false}),
    ]),
    walletOf('B'),
  ]);
  go();
  await store.dispatch(addCoinGroup({_id: 'group', coins: [ETH, USDT]}));
  expect(list(store, 'A')).toEqual([
    'ETH 0xA key of A',
    'DAI off 0xA key of A',
    'USDT 0xA key of A',
  ]);
});

it('a coin found by the scan is switched on again', () => {
  const store = makeStore([
    walletOf('A', [own('A', USDT, {isInWallet: false, totalAmount: '0'})]),
    walletOf('B'),
  ]);
  store.dispatch(
    addCoinsToWallet({
      clientId: 'A',
      coins: [own('A', USDT, {totalAmount: '7'}), own('A', DAI)],
    }),
  );
  expect(list(store, 'A')).toEqual([
    'ETH 0xA key of A',
    'USDT 0xA key of A',
    'DAI 0xA key of A',
  ]);
});

describe('while the coin on screen is refreshed', () => {
  const FIRST = {address: '0xA', privateKey: 'key of A', derivePath: 'm/0'};
  const NEW = {address: '0xNew', privateKey: 'key of new', derivePath: 'm/7'};

  it('an address that was added stays', async () => {
    const store = makeStore([
      walletOf('A', [], {coins: [own('A', ETH, {deriveAddresses: [FIRST]})]}),
      walletOf('B'),
    ]);
    addCustomDeriveAddressToWallet.mockResolvedValue({account: NEW});
    const refreshing = store.dispatch(refreshCurrentCoin({}));
    await store.dispatch(
      addCustomDeriveAddress({derivePath: 'm/7', chain_name: 'ethereum'}),
    );
    go();
    await refreshing;
    expect(
      walletIn(store, 'A').coins[0].deriveAddresses.map(item => item.address),
    ).toEqual(['0xA', '0xNew']);
  });

  it('a coin that was switched off stays off, and what was asked for is taken', async () => {
    const store = makeStore([
      walletOf('A', [], {
        coins: [own('A', ETH, {transactions: [{txid: 'old'}]})],
      }),
      walletOf('B'),
    ]);
    const refreshing = store.dispatch(
      refreshCurrentCoin({fetchTransaction: true}),
    );
    await store.dispatch(addOrToggleCoinInWallet(ETH));
    go();
    await refreshing;
    const [coin] = walletIn(store, 'A').coins;
    expect(coin.isInWallet).toBe(false);
    expect(coin.transactions.map(item => item.txid)).toEqual(['fetched']);
  });

  it('its wallet can be deleted, or all of them reset', async () => {
    for (const remove of [
      store => {
        store.dispatch(setCurrentWalletClientId('B'));
        store.dispatch(deleteWallet('A'));
      },
      store => store.dispatch(resetWallet()),
    ]) {
      const store = makeStore();
      const refreshing = store.dispatch(refreshCurrentCoin({}));
      remove(store);
      const left = store.getState().wallets.allWallets;
      go();
      expect((await refreshing).type).toBe(refreshCurrentCoin.fulfilled.type);
      expect(store.getState().wallets.allWallets).toEqual(left);
    }
  });
});

describe('locked while an answer was on its way', () => {
  const PUBLIC = JSON.stringify;
  it('a refreshed coin brings no key back', async () => {
    const store = makeStore();
    const one = store.dispatch(refreshCurrentCoin({}));
    const all = store.dispatch(refreshCoins());
    store.dispatch(clearWalletSecrets());
    const locked = store.getState().wallets.allWallets;
    go();
    expect((await one).type).toBe(refreshCurrentCoin.fulfilled.type);
    expect((await all).type).toBe(refreshCoins.fulfilled.type);
    expect(PUBLIC(store.getState().wallets.allWallets)).toBe(PUBLIC(locked));
  });

  it.each([
    ['the sign-in', hydrateWalletSecrets({v: 1, wallets: {}})],
    ['a new or restored account', vaultUnlocked()],
  ])(
    'nor does a coin that was being added; after %s they work again',
    async (_, signIn) => {
      const store = makeStore([walletOf('A', [], {coins: []}), walletOf('B')]);
      const adding = store.dispatch(addOrToggleCoinInWallet(ETH));
      store.dispatch(clearWalletSecrets());
      go();
      await adding;
      expect(walletIn(store, 'A').coins).toEqual([]);
      store.dispatch(signIn);
      await store.dispatch(addOrToggleCoinInWallet(ETH));
      expect(walletIn(store, 'A').coins).toHaveLength(1);
    },
  );
});

describe('extra addresses', () => {
  const FIRST = {address: '0xA', privateKey: 'key of A', derivePath: 'm/0'};
  const SECOND = {address: '0xA2', privateKey: 'key 2', derivePath: 'm/1'};

  it('are not added when the switch is off again', async () => {
    const store = makeStore();
    let finish;
    addDeriveAddresses.mockReturnValue(
      new Promise(resolve => {
        finish = () => resolve({deriveAddresses: [FIRST, SECOND]});
      }),
    );
    const adding = store.dispatch(addEVMAndTronDeriveAddresses());
    store.dispatch(removeEVMDeriveAddresses({clientId: 'A'}));
    finish();
    await adding;
    expect(walletIn(store, 'A').isEVMAddressesAdded).toBe(false);
    expect(walletIn(store, 'A').coins[0].deriveAddresses).toBeFalsy();
    expect(showToast.mock.calls.map(([toast]) => toast.title)).not.toContain(
      'Success',
    );
  });

  it.each([['solana'], ['tron'], ['base']])(
    'go when they are switched off: %s',
    chain_name => {
      const coin = own('A', ETH, {
        chain_name,
        address: '0xA2',
        privateKey: 'key 2',
        deriveAddresses: [FIRST, SECOND],
      });
      const store = makeStore([
        walletOf('A', [], {isEVMAddressesAdded: true, coins: [coin]}),
      ]);
      store.dispatch(removeEVMDeriveAddresses({clientId: 'A'}));
      expect(walletIn(store, 'A').coins[0]).toMatchObject({
        address: '0xA',
        deriveAddresses: null,
      });
    },
  );

  it('leave no old balance when they are switched off', () => {
    const store = makeStore([
      walletOf('A', [], {
        isEVMAddressesAdded: true,
        coins: [
          own('A', ETH, {
            address: '0xA2',
            privateKey: 'key 2',
            deriveAddresses: [FIRST, SECOND],
            totalAmount: '5',
            totalCourse: '9000',
            totalBalance: '5',
            totalBalanceCourse: '9000',
            transactions: [{txid: 'of the other address'}],
          }),
          own('A', USDT, {deriveAddresses: [FIRST, SECOND], totalAmount: '3'}),
        ],
      }),
      walletOf('B'),
    ]);
    store.dispatch(removeEVMDeriveAddresses({clientId: 'A'}));
    const [eth, usdt] = walletIn(store, 'A').coins;
    expect(eth).toMatchObject({
      address: '0xA',
      privateKey: 'key of A',
      totalAmount: '0',
      totalCourse: '0',
      totalBalance: '0',
      totalBalanceCourse: '0',
      transactions: [],
    });
    // It was on the first address already: its balance is right.
    expect(usdt.totalAmount).toBe('3');
  });

  it('says so when the address is in the list already', async () => {
    const store = makeStore([
      walletOf('A', [], {coins: [own('A', ETH, {deriveAddresses: [FIRST]})]}),
      walletOf('B'),
    ]);
    addCustomDeriveAddressToWallet.mockResolvedValue({
      account: {...FIRST, derivePath: 'm/0'},
    });
    await store.dispatch(
      addCustomDeriveAddress({derivePath: 'm/0', chain_name: 'ethereum'}),
    );
    const titles = showToast.mock.calls.map(([toast]) => toast.title);
    expect(titles).toContain('Already in your list');
    expect(titles).not.toContain('Success');
    expect(walletIn(store, 'A').coins[0].deriveAddresses).toHaveLength(1);
  });
});

it('privacy mode shows no balance of the address it leaves', () => {
  const FIRST = {address: '0xA', privateKey: 'key of A', derivePath: 'm/0'};
  const SECOND = {address: '0xA2', privateKey: 'key 2', derivePath: 'm/1'};
  const store = makeStore([
    walletOf('A', [], {
      privacyMode: true,
      coins: [
        own('A', ETH, {
          ...SECOND,
          totalAmount: '7',
          deriveAddresses: [FIRST, SECOND],
        }),
        own('A', USDT, {totalAmount: '5', deriveAddresses: [FIRST, SECOND]}),
      ],
    }),
  ]);
  store.dispatch(resetCoinsToDefaultAddressForPrivacyMode());
  const [eth, usdt] = walletIn(store, 'A').coins;
  expect(eth).toMatchObject({
    address: '0xA',
    privateKey: 'key of A',
    totalAmount: '0',
  });
  // It was on that address already.
  expect(usdt).toMatchObject({address: '0xA', totalAmount: '5'});
});

// The list was made again from the account's public key, so its addresses have
// no keys of their own (BIP-84 test vector).
describe('a Bitcoin address without a key of its own', () => {
  const XPRV = bip32
    .fromSeed(
      mnemonicToSeedSync(`${'abandon '.repeat(11)}about`),
      getNetworkByChainName('bitcoin'),
    )
    .derivePath("m/84'/0'/0'")
    .toBase58();
  const FIRST = {
    address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    derivePath: "m/84'/0'/0'/0/0",
  };
  const FIRST_KEY = 'KyZpNDKnfs94vbrwhJneDi77V6jF64PWPF8x5cdJb8ifgg2DUc9d';
  const USED = {
    address: 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g',
    derivePath: "m/84'/0'/0'/0/1",
    privateKey: 'key 2',
  };
  const btc = {
    ...own('A', ETH, {
      ...USED,
      _id: 'btc',
      symbol: 'BTC',
      chain_name: 'bitcoin',
      totalAmount: '7',
      deriveAddresses: [FIRST, USED],
    }),
    extendedPrivateKey: XPRV,
  };
  const reset = (coin, action) => {
    const store = makeStore([
      walletOf('A', [], {privacyMode: true, coins: [coin]}),
    ]);
    store.dispatch(action);
    return walletIn(store, 'A').coins[0];
  };

  it('privacy mode goes back to the first address with its key', () => {
    expect(
      reset(btc, resetCoinsToDefaultAddressForPrivacyMode()),
    ).toMatchObject({
      address: FIRST.address,
      privateKey: FIRST_KEY,
      totalAmount: '0',
    });
  });

  // That switch is for EVM, SOL and TRX only.
  it('stays as it is when the extra addresses are switched off', () => {
    expect(reset(btc, removeEVMDeriveAddresses({clientId: 'A'}))).toEqual(btc);
  });

  it('stays on its address while the keys are not there', () => {
    const locked = {...btc, extendedPrivateKey: undefined};
    expect(
      reset(locked, resetCoinsToDefaultAddressForPrivacyMode()),
    ).toMatchObject({address: USED.address, privateKey: 'key 2'});
  });
});

it('privacy mode can be asked for one wallet only', () => {
  const FIRST = {address: '0x1', privateKey: 'key 1'};
  const SECOND = {address: '0x2', privateKey: 'key 2'};
  const wallet = id =>
    walletOf(id, [], {
      privacyMode: true,
      coins: [own(id, ETH, {...SECOND, deriveAddresses: [FIRST, SECOND]})],
    });
  const store = makeStore([wallet('A'), wallet('B')]);
  store.dispatch(resetCoinsToDefaultAddressForPrivacyMode({clientId: 'B'}));
  expect(walletIn(store, 'A').coins[0].address).toBe('0x2');
  expect(walletIn(store, 'B').coins[0]).toMatchObject(FIRST);
});

describe('deleting a wallet', () => {
  const hiding = isHidden => ({
    hideSettings: {isHidden, secretCodeHash: 'h', secretCodeSalt: 's'},
  });

  it('refuses the last wallet that is not hidden with a code', () => {
    const store = makeStore([walletOf('A', [], hiding(false)), walletOf('B')]);
    expect(() => store.dispatch(deleteWallet('B'))).toThrow(
      'only wallet with keys that is not hidden',
    );
    expect(walletIn(store, 'B')).toBeDefined();
  });

  it('refuses the last wallet that has its keys', () => {
    const store = makeStore([
      walletOf('A', [], {phrase: undefined, coins: []}),
      walletOf('B'),
      walletOf('C', [], {phrase: undefined, coins: []}),
    ]);
    expect(() => store.dispatch(deleteWallet('B'))).toThrow('with keys');
    store.dispatch(deleteWallet('C'));
    expect(walletIn(store, 'B')).toBeDefined();
    expect(walletIn(store, 'C')).toBeUndefined();
  });

  it('deletes one of several, and a revealed one', () => {
    const store = makeStore([
      walletOf('A'),
      walletOf('B'),
      walletOf('C', [], hiding(false)),
    ]);
    store.dispatch(deleteWallet('B'));
    store.dispatch(deleteWallet('C'));
    expect(
      store.getState().wallets.allWallets.map(wallet => wallet.clientId),
    ).toEqual(['A']);
  });
});

describe('a coin that has the address of another wallet', () => {
  const entry = (owner, derivePath = "m/44'/60'/0'/0/0") => ({
    address: `0x${owner}`,
    privateKey: `key of ${owner}`,
    derivePath,
  });
  const withEntry = (owner, coin, extra) =>
    own(owner, coin, {deriveAddresses: [entry(owner)], ...extra});
  const damaged = () => [
    walletOf('A', [], {
      coins: [
        withEntry('B', ETH, {totalAmount: '5', transactions: [{txid: 'b'}]}),
        withEntry('A', USDT, {
          deriveAddresses: [{...entry('A'), privateKey: 'key of B'}],
        }),
      ],
    }),
    walletOf('B', [], {coins: [withEntry('B', ETH)]}),
  ];
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const ownerOf = phrase => phrase.replace('phrase of ', '');

  beforeEach(() => {
    getCoin.mockImplementation(async phrase => ({
      ...entry(ownerOf(phrase)),
      deriveAddresses: [entry(ownerOf(phrase))],
      getBalance: async () => '0',
    }));
    addCustomDeriveAddressToWallet.mockImplementation(
      async (_chain, phrase, path) => ({account: entry(ownerOf(phrase), path)}),
    );
  });

  it('gets its own one after sign-in, and the user is told', async () => {
    const store = makeStore(damaged());
    store.dispatch(repairWalletContracts());
    await settle();
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
    expect(list(store, 'B')).toEqual(['ETH 0xB key of B']);
    const [eth, usdt] = walletIn(store, 'A').coins;
    expect(eth.transactions).toEqual([]);
    expect(eth.deriveAddresses).toEqual([entry('A')]);
    expect(usdt.deriveAddresses).toEqual([entry('A')]);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0][0].message).toMatch(/in the other wallet/);

    store.dispatch(repairWalletContracts());
    await settle();
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('keeps an address nobody here owns, with its key, beside the own one', async () => {
    const [a] = damaged();
    const store = makeStore([a]);
    store.dispatch(repairWalletContracts());
    await settle();
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
    expect(walletIn(store, 'A').coins[0].deriveAddresses).toEqual([
      entry('A'),
      {address: '0xB', privateKey: 'key of B', isCustom: true},
    ]);
    const payload = extractVaultPayload(store.getState().wallets.allWallets);
    store.dispatch(clearWalletSecrets());
    store.dispatch(hydrateWalletSecrets(payload));
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A', 'USDT 0xA key of A']);
    expect(walletIn(store, 'A').coins[0].deriveAddresses[1].privateKey).toBe(
      'key of B',
    );
    store.dispatch(repairWalletContracts());
    await settle();
    expect(showToast).toHaveBeenCalledTimes(1);
    store.dispatch(removeEVMDeriveAddresses({clientId: 'A'}));
    expect(walletIn(store, 'A').coins[0].deriveAddresses[1].privateKey).toBe(
      'key of B',
    );
  });

  it('stays as it is when the wallet was locked meanwhile', async () => {
    const store = makeStore(damaged());
    store.dispatch(repairWalletContracts());
    store.dispatch(clearWalletSecrets());
    await settle();
    expect(walletIn(store, 'A').coins[0].address).toBe('0xB');
    expect(walletIn(store, 'A').coins[0].privateKey).toBeUndefined();
  });

  it('stays as it is when the other wallet was deleted meanwhile', async () => {
    const store = makeStore(damaged());
    store.dispatch(repairWalletContracts());
    store.dispatch(deleteWallet('B'));
    await settle();
    expect(walletIn(store, 'A').coins[0]).toMatchObject({
      address: '0xB',
      privateKey: 'key of B',
    });
  });

  it('stays as it is when the other wallet lost that key meanwhile', async () => {
    const store = makeStore(damaged());
    store.dispatch(repairWalletContracts());
    store.dispatch({
      type: 'wallets/setRepairedAddresses',
      payload: [
        {
          clientId: 'B',
          accounts: [
            {
              _id: 'eth',
              replaces: '0xB',
              knownAddresses: 1,
              address: '0xC',
              privateKey: 'key of C',
              deriveAddresses: [entry('C')],
            },
          ],
          records: {},
        },
      ],
    });
    await settle();
    expect(walletIn(store, 'A').coins[0]).toMatchObject({
      address: '0xB',
      privateKey: 'key of B',
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('does not come back from the address on record', async () => {
    const [a, b] = damaged();
    const record = {address: '0xB', privateKey: 'key of B', accountId: 'of B'};
    const store = makeStore([
      {...a, chain_existing_coin: {ethereum: record}},
      b,
    ]);
    store.dispatch(repairWalletContracts());
    await settle();
    expect(walletIn(store, 'A').chain_existing_coin.ethereum).toEqual({
      address: '0xA',
      privateKey: 'key of A',
    });
  });

  it('looks for coins on its older addresses again', async () => {
    const [a, b] = damaged();
    a.coins[0].isLegacyScanDone = true;
    const store = makeStore([a, b]);
    store.dispatch(repairWalletContracts());
    await settle();
    expect(walletIn(store, 'A').coins[0].isLegacyScanDone).toBe(false);
  });

  it('keeps an address that was added meanwhile', async () => {
    const answer = getCoin.getMockImplementation();
    getCoin.mockImplementation(async (...args) => {
      await settle();
      return answer(...args);
    });
    addCustomDeriveAddressToWallet.mockImplementation(
      async (_chain, _phrase, derivePath) => ({
        account: {address: '0xA5', privateKey: 'key of A5', derivePath},
      }),
    );
    const store = makeStore(damaged());
    store.dispatch(repairWalletContracts());
    await store.dispatch(
      addCustomDeriveAddress({
        clientId: 'A',
        chain_name: 'ethereum',
        derivePath: "m/44'/60'/5'/0/0",
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    walletIn(store, 'A').coins.forEach(coin =>
      expect(coin.deriveAddresses.map(item => item.derivePath)).toContain(
        "m/44'/60'/5'/0/0",
      ),
    );
  });

  it.each([
    ['all coins', () => refreshCoins()],
    ['the open coin', () => refreshCurrentCoin()],
  ])('keeps its repaired key during a refresh of %s', async (_n, run) => {
    let answer;
    const answered = new Promise(resolve => {
      answer = resolve;
    });
    const derive = getCoin.getMockImplementation();
    getCoin.mockImplementation(async (phrase, coin, ...rest) => {
      if (coin._id) {
        await answered;
        return {...coin, getBalance: async () => '0'};
      }
      return {
        ...(await derive(phrase, coin, ...rest)),
        extendedPrivateKey: 'account of A',
        extendedPublicKey: 'public account of A',
      };
    });
    const halfSaved = own('A', ETH, {
      privateKey: 'key of B',
      extendedPrivateKey: 'account of B',
      extendedPublicKey: 'public account of B',
    });
    const store = makeStore([
      walletOf('A', [], {coins: [halfSaved]}),
      walletOf('B'),
    ]);
    const refresh = store.dispatch(run());
    store.dispatch(repairWalletContracts());
    await settle();
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A']);
    answer();
    await refresh;
    await settle();
    expect(list(store, 'A')).toEqual(['ETH 0xA key of A']);
    expect(walletIn(store, 'A').coins[0]).toMatchObject({
      extendedPrivateKey: 'account of A',
      extendedPublicKey: 'public account of A',
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  it('says nothing when the coin changed meanwhile and still shows the other one', async () => {
    const answer = getCoin.getMockImplementation();
    getCoin.mockImplementation(async (...args) => {
      await settle();
      return answer(...args);
    });
    addCustomDeriveAddressToWallet.mockImplementation(
      async (_chain, _phrase, derivePath) => ({
        account: {address: '0xA5', privateKey: 'key of A5', derivePath},
      }),
    );
    const [a, b] = damaged();
    const store = makeStore([
      {
        ...a,
        coins: [a.coins[0]],
        chain_existing_coin: {ethereum: {address: '0xB'}},
      },
      b,
    ]);
    store.dispatch(repairWalletContracts());
    await store.dispatch(
      addCustomDeriveAddress({
        clientId: 'A',
        chain_name: 'ethereum',
        derivePath: "m/44'/60'/5'/0/0",
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    const {coins, chain_existing_coin} = walletIn(store, 'A');
    expect(coins[0].address).toBe('0xB');
    expect(chain_existing_coin.ethereum.address).toBe('0xA');
    expect(showToast).not.toHaveBeenCalledWith(
      expect.objectContaining({title: 'Wallet address corrected'}),
    );
  });

  it('says nothing when the wallet was hidden meanwhile', async () => {
    const store = makeStore(damaged().reverse());
    store.dispatch(repairWalletContracts());
    store.dispatch({
      type: 'wallets/setWalletHideSettings',
      payload: {clientId: 'A', secretCodeHash: 'h', secretCodeSalt: 's'},
    });
    await settle();
    expect(walletIn(store, 'A').coins[0].address).toBe('0xB');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('does not name the other wallet while that one is hidden', async () => {
    const [a, b] = damaged();
    const store = makeStore([a, {...b, hideSettings: {isHidden: true}}]);
    store.dispatch(repairWalletContracts());
    await settle();
    expect(walletIn(store, 'A').coins[0].address).toBe('0xA');
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0][0].message).not.toMatch(/wallets/);
    store.dispatch(setWalletRevealed({clientId: 'B', isHidden: false}));
    store.dispatch(repairWalletContracts());
    await settle();
    expect(walletIn(store, 'A').coins[0].deriveAddresses).toEqual([entry('A')]);
  });
});
