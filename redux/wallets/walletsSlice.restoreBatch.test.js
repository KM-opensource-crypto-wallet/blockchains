/**
 * Restoring wallets from a Drive backup: wallets from a backup without a
 * backup password get their addresses and keys worked out again from their
 * own phrase; wallets from a password-protected backup are taken as they are.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.restoreBatch.test.js
 */
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(async (phrase, coin) => ({
    address: `${coin.chain_name}-from-phrase`,
    privateKey: `pk-${coin.chain_name}-from-phrase`,
  })),
  getHashString: jest.fn(),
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
  reportExchangeTransactionHash: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  SCHEDULED_PAYMENT_NOTIFICATION_TYPE: 'scheduledPayment',
  MAX_PENDING_TRIGGER_NOTIFICATIONS: 50,
  requestLocalNotificationPermission: jest.fn(),
  collectPaymentsForReminders: jest.fn(() => []),
  getReminderSlotUsage: jest.fn(() => ({})),
  getPaymentIdsWithDisplayedReminders: jest.fn(async () => []),
  cancelDisplayedRemindersForPayment: jest.fn(),
  reconcileScheduledPaymentNotifications: jest.fn(),
  createScheduledPaymentNotification: jest.fn(),
}));

import {
  clearWalletHideSettings,
  createWallet,
  createWalletsBatch,
  deleteWallet,
  setWalletHideSettings,
  updateWalletName,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';

const walletsReducer = walletsSlice.reducer;
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {addCustomDeriveAddressToWallet} from 'myWallet/wallet.service';
import {extractVaultPayload} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';

const OTHER = '0x9999999999999999999999999999999999999999';
const state = {wallets: {allWallets: [], maxWallet: 100}};

const run = async wallets => {
  const dispatch = jest.fn();
  const action = await createWalletsBatch(wallets)(
    dispatch,
    () => state,
    undefined,
  );
  return action.payload;
};

const backupWallet = (clientId, extra = {}) => ({
  clientId,
  walletName: `Wallet ${clientId}`,
  phrase: 'test phrase',
  coins: [
    {
      _id: 'eth',
      symbol: 'ETH',
      chain_name: 'ethereum',
      address: OTHER,
      privateKey: 'pk-x',
    },
  ],
  ...extra,
});

describe('createWalletsBatch', () => {
  beforeEach(() => getCoin.mockClear());

  it('rebuilds wallets from a backup without a password', async () => {
    const {newWallets, failedWallets} = await run([
      backupWallet('w1', {fromLegacyBackup: true}),
    ]);
    expect(failedWallets).toEqual([]);
    expect(newWallets[0].coins[0]).toMatchObject({
      address: 'ethereum-from-phrase',
      privateKey: 'pk-ethereum-from-phrase',
    });
    expect(JSON.stringify(newWallets)).not.toContain(OTHER);
    expect(newWallets[0].fromLegacyBackup).toBeUndefined();
  });

  it('takes wallets from a password-protected backup as they are', async () => {
    const {newWallets} = await run([backupWallet('w2')]);
    expect(newWallets[0].coins[0].address).toBe(OTHER);
    expect(getCoin).not.toHaveBeenCalled();
  });

  // Only the path of the backup is used.
  describe('addresses with a path of their own, from a backup without a password', () => {
    const PATH = "m/44'/60'/7'/0/0";
    const account = {
      address: '0xAbC7',
      privateKey: 'pk-7-from-phrase',
      derivePath: PATH,
    };
    const restore = item =>
      run([
        backupWallet('w1', {
          fromLegacyBackup: true,
          coins: [
            {
              symbol: 'ETH',
              chain_name: 'ethereum',
              deriveAddresses: [{address: OTHER}, {isCustom: true, ...item}],
            },
          ],
        }),
      ]);
    beforeEach(() =>
      addCustomDeriveAddressToWallet.mockResolvedValue({account}),
    );
    afterEach(() => addCustomDeriveAddressToWallet.mockReset());

    it('come back when the phrase gives the same address', async () => {
      const {newWallets, hasMissingAddresses} = await restore({
        derivePath: PATH,
        address: '0xabc7',
        privateKey: 'pk-x',
      });
      expect(addCustomDeriveAddressToWallet).toHaveBeenCalledWith(
        'ethereum',
        'test phrase',
        PATH,
      );
      expect(newWallets[0].coins[0].deriveAddresses).toEqual([
        {
          address: 'ethereum-from-phrase',
          privateKey: 'pk-ethereum-from-phrase',
        },
        {...account, isCustom: true},
      ]);
      expect(hasMissingAddresses).toBe(false);
      expect(newWallets[0]).not.toHaveProperty('missingAddresses');
    });

    it('are named when they are the extra ones', async () => {
      const {newWallets, hasMissingAddresses} = await run([
        backupWallet('w1', {
          fromLegacyBackup: true,
          coins: [
            {
              symbol: 'ETH',
              chain_name: 'ethereum',
              deriveAddresses: Array.from({length: 50}, (_, i) => ({
                derivePath: `m/44'/60'/0'/${i}/0`,
                address: OTHER,
              })),
            },
          ],
        }),
      ]);
      expect(addCustomDeriveAddressToWallet).not.toHaveBeenCalled();
      expect(hasMissingAddresses).toBe(true);
      expect(newWallets[0].missingAddresses).toEqual([
        {chain_name: 'ethereum', derivePath: undefined, isExtra: true},
      ]);
    });

    it('stay out when it gives another one', async () => {
      const {newWallets, hasMissingAddresses} = await restore({
        derivePath: PATH,
        address: OTHER,
      });
      expect(JSON.stringify(newWallets)).not.toContain(OTHER);
      expect(newWallets[0].coins[0].deriveAddresses).toEqual([]);
      expect(hasMissingAddresses).toBe(true);
      // Kept by the wallet itself, for the Home page.
      expect(newWallets[0].missingAddresses).toEqual([
        {chain_name: 'ethereum', derivePath: PATH},
      ]);
    });
  });

  it('drops the rates of the backup: its currency can be another one', async () => {
    const {newWallets} = await run([
      {
        clientId: 'w5',
        walletName: 'Euro',
        coins: [
          {
            symbol: 'ETH',
            totalAmount: '2',
            totalCourse: '6000.00',
            currencyRate: 3000,
          },
        ],
      },
    ]);
    expect(newWallets[0].coins[0]).toMatchObject({
      totalAmount: '2',
      totalCourse: '0',
      currencyRate: 0,
    });
  });

  // Two restores at the same time: deleting one of two would delete both.
  it('adds a wallet that is in the list by now only once', () => {
    const add = state =>
      walletsSlice.reducer(state, {
        type: createWalletsBatch.fulfilled.type,
        payload: {newWallets: [backupWallet('w1')]},
      });
    const once = add({
      ...walletsSlice.getInitialState(),
      allWallets: [backupWallet('main')],
    });
    expect(once.allWallets.map(({clientId}) => clientId)).toEqual([
      'main',
      'w1',
    ]);
    expect(add(once).allWallets).toEqual(once.allWallets);
  });

  it('reports a wallet without a phrase or key from such a backup as failed', async () => {
    const {newWallets, failedWallets} = await run([
      backupWallet('w3', {fromLegacyBackup: true, phrase: undefined}),
      backupWallet('w4', {fromLegacyBackup: true}),
    ]);
    expect(failedWallets).toEqual([{clientId: 'w3'}]);
    expect(newWallets.map(wallet => wallet.clientId)).toEqual(['w4']);
  });

  // Only a token with a contract is paid as a token, all else moves the coin of
  // the network: so what a coin is called comes from the coin list.
  describe('the coins of a backup without a password', () => {
    const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
    const currencies = [
      {_id: 'eth', symbol: 'ETH', name: 'Ethereum', type: 'coin', decimal: 18},
      {
        _id: 'usdt',
        symbol: 'USDT',
        name: 'Tether USD',
        type: 'token',
        contractAddress: USDT,
        decimal: 6,
      },
    ].map(coin => ({
      ...coin,
      chain_name: 'ethereum',
      chain_display_name: 'Ethereum',
    }));
    const restoreCoins = async coins => {
      const action = await createWalletsBatch([
        backupWallet('w1', {
          fromLegacyBackup: true,
          coins: coins.map(coin => ({chain_name: 'ethereum', ...coin})),
        }),
      ])(jest.fn(), () => ({...state, currency: {currencies}}), undefined);
      return action.payload;
    };
    const usdt = {_id: 'usdt', symbol: 'USDT', name: 'Tether USD', decimal: 18};

    it('leaves out a token without a contract', async () => {
      const {newWallets, skippedCoins} = await restoreCoins([
        {...usdt, type: 'token'},
        {...usdt, type: 'token', contractAddress: ' '},
      ]);
      expect(newWallets[0].coins).toEqual([]);
      expect(skippedCoins).toBe(2);
    });

    it.each([undefined, USDT])(
      "calls the network's own coin by its own name (contract %s)",
      async contractAddress => {
        const {newWallets} = await restoreCoins([
          {...usdt, type: 'coin', contractAddress},
        ]);
        expect(newWallets[0].coins).toHaveLength(1);
        expect(newWallets[0].coins[0]).toMatchObject(currencies[0]);
        expect(newWallets[0].coins[0].contractAddress).toBeUndefined();
      },
    );

    it('takes a listed token as the list has it', async () => {
      const {newWallets} = await restoreCoins([
        {
          ...usdt,
          symbol: 'DAI',
          type: 'token',
          contractAddress: USDT.toLowerCase(),
          chain_display_name: 'Tron',
          isInWallet: false,
        },
      ]);
      expect(newWallets[0].coins[0]).toMatchObject({
        ...currencies[1],
        isInWallet: false,
      });
    });

    // The list can lack a network: not loaded yet, or taken off.
    it("calls a network's own coin by the ticker of the network", async () => {
      const polygon = {chain_name: 'polygon', type: 'coin'};
      const {newWallets, skippedCoins} = await restoreCoins([
        {_id: 'old', symbol: 'MATIC', name: 'Polygon Matic', ...polygon},
        {...usdt, chain_name: 'litecoin', type: 'coin'},
        {...usdt, chain_name: 'cardano', type: 'coin'},
      ]);
      expect(
        newWallets[0].coins.map(({symbol, name}) => [symbol, name]),
      ).toEqual([
        ['POL', 'POL'],
        ['LTC', 'LTC'],
        ['ADA', 'ADA'],
      ]);
      expect(skippedCoins).toBe(0);
      const right = await restoreCoins([
        {_id: 'pol', symbol: 'Pol', ...polygon},
        {_id: 'ltc', symbol: 'LTC', chain_name: 'litecoin', type: 'coin'},
      ]);
      expect(right.newWallets[0].coins.map(({_id}) => _id)).toEqual([
        'pol',
        'ltc',
      ]);
      expect(right.skippedCoins).toBe(0);
    });

    // A refresh puts its answers back by id.
    it('never gives two coins one id', async () => {
      const token = (_id, digit) => ({
        _id,
        symbol: `T${digit}`,
        type: 'token',
        contractAddress: `0x${digit.repeat(40)}`,
      });
      const {newWallets} = await restoreCoins([
        token('eth', '1'),
        token('own', '2'),
        token('own', '3'),
        token(undefined, '4'),
        {_id: 'eth', symbol: 'ETH', type: 'coin'},
      ]);
      const ids = newWallets[0].coins.map(({_id}) => _id);
      expect(new Set(ids).size).toBe(5);
      expect(ids.every(id => typeof id === 'string' && id)).toBe(true);
      expect(ids[1]).toBe('own');
      expect(ids[4]).toBe('eth');
    });

    it('lists the same coin once, and keeps a token of the user', async () => {
      const own = {
        _id: 'mine',
        symbol: 'MINE',
        type: 'token',
        contractAddress: OTHER,
        decimal: 9,
      };
      const {newWallets, skippedCoins} = await restoreCoins([
        {_id: 'eth', symbol: 'ETH', type: 'coin'},
        {...usdt, type: 'coin'},
        own,
      ]);
      expect(newWallets[0].coins.map(({symbol}) => symbol)).toEqual([
        'ETH',
        'MINE',
      ]);
      expect(newWallets[0].coins[1]).toMatchObject(own);
      expect(skippedCoins).toBe(0);
    });
  });

  // The vault keeps the keys under the id of the wallet: two wallets with one
  // id, or an id that is a name every object has, would leave one without keys.
  describe('the ids of a backup', () => {
    const phraseOf = ({phrase}) => phrase;
    const expectAllKeysKept = newWallets => {
      const {wallets} = JSON.parse(
        JSON.stringify(extractVaultPayload(newWallets)),
      );
      expect(Object.keys(wallets)).toHaveLength(newWallets.length);
      newWallets.forEach(wallet => {
        expect(wallets[wallet.clientId].phrase).toBe(phraseOf(wallet));
      });
    };

    it.each([true, false])(
      'gives the second of two wallets with one id its own (without a password: %s)',
      async fromLegacyBackup => {
        const {newWallets} = await run([
          backupWallet('w1', {fromLegacyBackup, phrase: 'first'}),
          backupWallet('w1', {fromLegacyBackup, phrase: 'second'}),
        ]);
        expect(newWallets.map(phraseOf)).toEqual(['first', 'second']);
        expect(newWallets[0].clientId).toBe('w1');
        expect(newWallets[1].clientId).not.toBe('w1');
        expectAllKeysKept(newWallets);
      },
    );

    // An older version could write one wallet twice; the first is the newest.
    it.each([true, false])(
      'takes a wallet that is in the backup twice once (without a password: %s)',
      async fromLegacyBackup => {
        const copy = extra => backupWallet('w1', {fromLegacyBackup, ...extra});
        const key = {phrase: undefined, privateKey: 'k'};
        const {newWallets, failedWallets} = await run([
          copy({walletName: 'New name'}),
          copy({walletName: 'Old name'}),
          backupWallet('w2', {fromLegacyBackup, ...key}),
          backupWallet('w2', {fromLegacyBackup, ...key}),
        ]);
        expect(newWallets.map(({walletName}) => walletName)).toEqual([
          'New name',
          'Wallet w2',
        ]);
        expect(newWallets.map(({clientId}) => clientId)).toEqual(['w1', 'w2']);
        expect(failedWallets).toEqual([]);
      },
    );

    it.each([true, false])(
      'keeps what only one of the two has (without a password: %s)',
      async fromLegacyBackup => {
        const coin = extra => ({
          _id: extra.symbol,
          chain_name: 'ethereum',
          type: 'coin',
          address: 'a',
          privateKey: 'k',
          ...extra,
        });
        const token = digit =>
          coin({
            symbol: `T${digit}`,
            type: 'token',
            contractAddress: `0x${digit.repeat(40)}`,
          });
        const copy = coins => backupWallet('w1', {fromLegacyBackup, coins});
        const {newWallets} = await run([
          copy([coin({symbol: 'ETH'}), token('1')]),
          copy([
            token('1'),
            token('2'),
            coin({symbol: 'ETH'}),
            coin({symbol: 'BTC', chain_name: 'bitcoin'}),
          ]),
        ]);
        expect(newWallets).toHaveLength(1);
        expect(newWallets[0].coins.map(({symbol}) => symbol)).toEqual([
          'ETH',
          'T1',
          'T2',
          'BTC',
        ]);
      },
    );

    it('keeps the addresses that only one of the two has', async () => {
      const at = address => ({address, derivePath: address, privateKey: 'k'});
      const copy = deriveAddresses =>
        backupWallet('w1', {
          coins: [
            {
              _id: 'eth',
              symbol: 'ETH',
              chain_name: 'ethereum',
              deriveAddresses,
            },
          ],
        });
      const {newWallets} = await run([
        copy([at('first'), at('new')]),
        copy([at('first'), at('old')]),
      ]);
      expect(
        newWallets[0].coins[0].deriveAddresses.map(({address}) => address),
      ).toEqual(['first', 'new', 'old']);
    });

    it('keeps two wallets of one phrase that have ids of their own', async () => {
      const {newWallets} = await run([backupWallet('w1'), backupWallet('w2')]);
      expect(newWallets.map(({clientId}) => clientId)).toEqual(['w1', 'w2']);
    });

    it.each(['__proto__', 'constructor', 'toString', 7, {}, ['w1'], ' ', ''])(
      'replaces an id that is none: %p',
      async clientId => {
        const {newWallets} = await run([
          backupWallet(clientId, {
            fromLegacyBackup: true,
            walletName: 'A',
            phrase: 'first',
          }),
          backupWallet('w2', {fromLegacyBackup: true, phrase: 'second'}),
        ]);
        expect(newWallets[0].clientId).toMatch(/^[0-9a-f-]{36}$/);
        expect(newWallets[1].clientId).toBe('w2');
        expectAllKeysKept(newWallets);
      },
    );

    it('keeps every id the app itself has made', async () => {
      const ids = [
        '3f0c8a52-6d0e-4c0b-9b6a-0f5a4f1f7c11',
        '9b2d7c1e-1f5b-4b7e-8a57-1c2d3e4f5a6b',
      ];
      const {newWallets} = await run(ids.map(id => backupWallet(id)));
      expect(newWallets.map(({clientId}) => clientId)).toEqual(ids);
    });
  });
});

// A deleted wallet leaves its id behind, so a copy of its keys still in the
// vault is never turned back into a wallet (security/vaultOnlyWallets).
describe('deleted wallet ids', () => {
  const start = walletsReducer(undefined, {type: '@@init'});

  it('remembers the id of a deleted wallet', () => {
    const state = {
      ...start,
      allWallets: [{clientId: 'a'}, {clientId: 'b'}],
      currentWalletClientId: 'a',
    };
    const next = walletsReducer(state, deleteWallet('b'));
    expect(next.allWallets.map(w => w.clientId)).toEqual(['a']);
    expect(next.deletedWalletIds).toEqual(['b']);
  });

  it('a wallet rebuilt in the background keeps its id and the current wallet', () => {
    const state = {
      ...start,
      allWallets: [{clientId: 'a'}],
      currentWalletClientId: 'a',
    };
    const fulfilled = (keepCurrentWallet, clientId) => ({
      type: createWallet.fulfilled.type,
      payload: {
        newStoreWallet: {clientId, walletName: 'Recovered wallet', coins: []},
        keepCurrentWallet,
      },
    });
    const kept = walletsReducer(state, fulfilled(true, 'lost'));
    expect(kept.allWallets.map(w => w.clientId)).toEqual(['a', 'lost']);
    expect(kept.currentWalletClientId).toBe('a');
    // A wallet the user creates is still selected, as before.
    const created = walletsReducer(state, fulfilled(false, 'new'));
    expect(created.currentWalletClientId).toBe('new');
  });
});

// A wallet that hid itself again is changed only after it is revealed with
// its code, and hidden wallets never show through names.
describe('hidden wallets', () => {
  const start = walletsReducer(undefined, {type: '@@init'});
  const hidden = {
    clientId: 'h',
    walletName: 'Secret',
    hideSettings: {
      isHidden: true,
      secretCodeSalt: 's',
      secretCodeHash: 'x',
      relockOption: 'RELAUNCH',
    },
  };
  const state = {
    ...start,
    allWallets: [{clientId: 'a', walletName: 'Main Wallet'}, hidden],
    currentWalletClientId: 'a',
  };

  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => console.warn.mockRestore());

  it('refuses rename, new hide settings and un-hiding while hidden', () => {
    let next = walletsReducer(
      state,
      updateWalletName({clientId: 'h', walletName: 'Renamed'}),
    );
    next = walletsReducer(
      next,
      setWalletHideSettings({
        clientId: 'h',
        secretCodeSalt: 'new',
        secretCodeHash: 'new',
      }),
    );
    next = walletsReducer(next, clearWalletHideSettings({clientId: 'h'}));
    expect(next.allWallets[1]).toEqual(hidden);
  });

  it('a restored wallet may take a hidden wallet name, and is not renamed for it', async () => {
    const action = await createWalletsBatch([
      {clientId: 'r', walletName: 'Secret', phrase: 'p', coins: []},
      {clientId: 's', walletName: 'Main Wallet', phrase: 'q', coins: []},
    ])(jest.fn(), () => ({wallets: state}), undefined);
    expect(action.payload.newWallets.map(w => w.walletName)).toEqual([
      'Secret',
      'Backup Main Wallet',
    ]);
  });
});
