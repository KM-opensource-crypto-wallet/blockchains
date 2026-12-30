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
    {_id: 'eth', chain_name: 'ethereum', address: OTHER, privateKey: 'pk-x'},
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
