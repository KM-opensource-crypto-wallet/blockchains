/**
 * Hiding a wallet with a code seals its keys; revealing it with the same
 * code (in any letter case or spacing) opens them; a hidden wallet restored
 * from the vault without its data is rebuilt when revealed.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/walletsSlice.hiddenWallet.test.js
 */
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(async () => ({address: '0xrebuilt', privateKey: 'pk'})),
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

jest.mock('dok-wallet-blockchain-networks/security/vaultCore', () => {
  const actual = jest.requireActual(
    'dok-wallet-blockchain-networks/security/vaultCore',
  );
  return {
    ...actual,
    wrapDek: (dek, password, options = {}) =>
      actual.wrapDek(dek, password, {iterations: 1000, ...options}),
  };
});

import {configureStore} from '@reduxjs/toolkit';
import {
  addHiddenWalletPlaceholders,
  hideWalletWithCode,
  refreshCoins,
  refreshCurrentCoin,
  rehideWalletsOnBackground,
  revealHiddenWallet,
  setWalletRevealed,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {
  closeWallet,
  isWalletKeyOpen,
  isWalletSealed,
  openWallet,
  resetHiddenWalletVault,
  sealWallet,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import {fetchCoinByChainAPI} from 'dok-wallet-blockchain-networks/service/dokApi';
import {hashSecretCode} from 'utils/hideWallet';

const HEX = '0x' + '7'.repeat(64);
const SALT = 'ab'.repeat(16);
// A private-key wallet's vault entry (its chain named by chainExisting).
const KEY_ENTRY = {
  privateKey: HEX,
  chainExisting: {ethereum: {privateKey: HEX}},
};
// A code's check values, as the hide screen saves them (fewer rounds).
const checkValues = async code => ({
  isHidden: true,
  secretCodeSalt: SALT,
  secretCodeIterations: 1000,
  secretCodeHash: await hashSecretCode(code, SALT, 1000),
});
const makeStore = allWallets =>
  configureStore({
    reducer: {
      wallets: walletsSlice.reducer,
      // What creating a wallet reads from the other slices.
      settings: (state = {localCurrency: 'USD'}) => state,
      currency: (state = {currencies: []}) => state,
    },
    middleware: gdm => gdm({serializableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets,
        currentWalletClientId: 'a',
      },
    },
  });

// Real key stretching: slow when many suites run at once.
jest.setTimeout(30000);

describe('hidden wallet thunks', () => {
  beforeEach(() => resetHiddenWalletVault());

  it('seals on hide and opens on reveal with the same code in another form', async () => {
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      {clientId: 'b', walletName: 'Savings', privateKey: HEX, coins: []},
    ]);
    await store
      .dispatch(
        hideWalletWithCode({
          clientId: 'b',
          code: ' Code12 ',
          settings: {secretCodeSalt: 's', secretCodeHash: 'h'},
        }),
      )
      .unwrap();
    expect(isWalletSealed('b')).toBe(true);
    expect(store.getState().wallets.allWallets[1].hideSettings.isHidden).toBe(
      true,
    );
    closeWallet('b');

    await expect(
      store
        .dispatch(revealHiddenWallet({clientId: 'b', code: 'nope'}))
        .unwrap(),
    ).rejects.toBeDefined();
    expect(store.getState().wallets.allWallets[1].hideSettings.isHidden).toBe(
      true,
    );

    await store
      .dispatch(revealHiddenWallet({clientId: 'b', code: 'CODE12'}))
      .unwrap();
    expect(isWalletKeyOpen('b')).toBe(true);
    expect(store.getState().wallets.allWallets[1].hideSettings.isHidden).toBe(
      false,
    );
  });

  it('a wallet hidden before sealing existed is sealed when revealed', async () => {
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      {
        clientId: 'b',
        walletName: 'Old',
        privateKey: HEX,
        coins: [],
        hideSettings: await checkValues('abcde'),
      },
    ]);
    await store
      .dispatch(revealHiddenWallet({clientId: 'b', code: 'ABCDE'}))
      .unwrap();
    expect(isWalletSealed('b')).toBe(true);
    expect(isWalletKeyOpen('b')).toBe(true);
  });

  it('a wallet hidden before sealing existed opens only with its own code', async () => {
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      {
        clientId: 'b',
        walletName: 'Old',
        privateKey: HEX,
        coins: [],
        hideSettings: await checkValues('abcde'),
      },
    ]);
    await expect(
      store
        .dispatch(revealHiddenWallet({clientId: 'b', code: 'other-code'}))
        .unwrap(),
    ).rejects.toBeDefined();
    expect(isWalletSealed('b')).toBe(false);
    expect(store.getState().wallets.allWallets[1].hideSettings.isHidden).toBe(
      true,
    );
  });

  it('a restored hidden wallet stays a hidden wallet once revealed', async () => {
    const hideSettings = await checkValues('abcde');
    await sealWallet('h', KEY_ENTRY, 'abcde');
    closeWallet('h');
    fetchCoinByChainAPI.mockResolvedValueOnce({
      _id: 'eth',
      chain_name: 'ethereum',
      symbol: 'ETH',
      type: 'coin',
    });
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
    ]);
    store.dispatch(
      addHiddenWalletPlaceholders({wallets: [{clientId: 'h', hideSettings}]}),
    );
    await store
      .dispatch(revealHiddenWallet({clientId: 'h', code: 'abcde'}))
      .unwrap();
    const wallets = store.getState().wallets.allWallets;
    expect(wallets.map(w => w.clientId)).toEqual(['a', 'h']);
    expect(wallets[1].isHiddenPlaceholder).toBeUndefined();
    expect(wallets[1].hideSettings).toMatchObject({
      isHidden: false,
      secretCodeHash: hideSettings.secretCodeHash,
    });
    // Still sealed with its code, and its key open while revealed.
    expect(isWalletSealed('h')).toBe(true);
    expect(isWalletKeyOpen('h')).toBe(true);
  });

  it('a restored hidden wallet opened twice while it is rebuilt is listed once', async () => {
    const hideSettings = await checkValues('abcde');
    await sealWallet('h', KEY_ENTRY, 'abcde');
    closeWallet('h');
    const ethereum = {
      _id: 'eth',
      chain_name: 'ethereum',
      symbol: 'ETH',
      type: 'coin',
    };
    const answers = [];
    fetchCoinByChainAPI.mockImplementation(
      () => new Promise(resolve => answers.push(() => resolve(ethereum))),
    );
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
    ]);
    store.dispatch(
      addHiddenWalletPlaceholders({wallets: [{clientId: 'h', hideSettings}]}),
    );
    const reveal = () =>
      store.dispatch(revealHiddenWallet({clientId: 'h', code: 'abcde'}));
    const taps = [reveal(), reveal()];
    while (answers.length < 2) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    // Either tap can be the first to ask: the two unlocks run side by side.
    answers[0]();
    await Promise.race(taps);
    // The wallet is hidden again before the second rebuild is done.
    store.dispatch(setWalletRevealed({clientId: 'h', isHidden: true}));
    answers[1]();
    await Promise.all(taps);
    fetchCoinByChainAPI.mockReset();

    const listed = store
      .getState()
      .wallets.allWallets.filter(wallet => wallet.clientId === 'h');
    expect(listed).toHaveLength(1);
    expect(listed[0].isHiddenPlaceholder).toBeUndefined();
    // What the user did after the first one stays: it is hidden.
    expect(listed[0].hideSettings.isHidden).toBe(true);
  });

  describe('a balance refresh that ends after its wallet was hidden', () => {
    const HIDDEN_COIN = {
      _id: 'eth',
      chain_name: 'ethereum',
      symbol: 'ETH',
      address: '0xb',
    };
    const REFRESHED = {...HIDDEN_COIN, privateKey: HEX, totalAmount: '5'};
    const stateWith = async isHidden => ({
      ...walletsSlice.reducer(undefined, {type: '@@init'}),
      allWallets: [
        {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
        {
          clientId: 'b',
          walletName: 'Savings',
          coins: [HIDDEN_COIN],
          hideSettings: {...(await checkValues('code12')), isHidden},
        },
      ],
      currentWalletClientId: 'a',
    });
    const refreshes = [
      refreshCoins.fulfilled(
        {coinData: [REFRESHED], currentWalletClientId: 'b'},
        'r1',
        undefined,
      ),
      refreshCurrentCoin.fulfilled(
        {
          updatedCurrentCoin: REFRESHED,
          refreshedAddress: HIDDEN_COIN.address,
          walletClientId: 'b',
        },
        'r2',
        undefined,
      ),
    ];

    it.each(refreshes.map(action => [action.type, action]))(
      '%s does not put its keys back into memory',
      async (_, action) => {
        const state = await stateWith(true);
        const after = walletsSlice.reducer(state, action);
        expect(after.allWallets[1].coins).toEqual([HIDDEN_COIN]);
        expect(JSON.stringify(after.allWallets)).not.toContain(HEX);
      },
    );

    it.each(refreshes.map(action => [action.type, action]))(
      '%s still updates a wallet that is shown',
      async (_, action) => {
        const state = await stateWith(false);
        const after = walletsSlice.reducer(state, action);
        expect(after.allWallets[1].coins[0].totalAmount).toBe('5');
      },
    );
  });

  it('keeps a restored hidden wallet when rebuilding it fails', async () => {
    const hideSettings = await checkValues('abcde');
    await sealWallet('h', KEY_ENTRY, 'abcde');
    closeWallet('h');
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
    ]);
    store.dispatch(
      addHiddenWalletPlaceholders({wallets: [{clientId: 'h', hideSettings}]}),
    );
    fetchCoinByChainAPI.mockRejectedValueOnce(new Error('offline'));
    await expect(
      store
        .dispatch(revealHiddenWallet({clientId: 'h', code: 'abcde'}))
        .unwrap(),
    ).rejects.toBeDefined();
    const wallets = store.getState().wallets.allWallets;
    expect(wallets.map(w => w.clientId)).toEqual(['a', 'h']);
    expect(wallets[1]).toMatchObject({
      isHiddenPlaceholder: true,
      hideSettings: {
        isHidden: true,
        secretCodeHash: hideSettings.secretCodeHash,
      },
    });
    expect(isWalletSealed('h')).toBe(true);
    expect(isWalletKeyOpen('h')).toBe(false);
  });

  it('refuses a new code when the wallet hid itself while it was being saved', async () => {
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      {
        clientId: 'b',
        walletName: 'Savings',
        privateKey: HEX,
        coins: [],
        hideSettings: {
          ...(await checkValues('oldcode1')),
          isHidden: false,
          relockOption: 'BACKGROUND',
        },
      },
    ]);
    await sealWallet('b', {privateKey: HEX}, 'oldcode1');
    const saving = store.dispatch(
      hideWalletWithCode({
        clientId: 'b',
        code: 'newcode1',
        settings: {
          ...(await checkValues('newcode1')),
          relockOption: 'BACKGROUND',
        },
      }),
    );
    // The app goes to the background while the new code is being wrapped.
    store.dispatch(rehideWalletsOnBackground());
    await expect(saving.unwrap()).rejects.toBeDefined();
    // Still the old code everywhere: its check values and its sealed copy.
    const b = store.getState().wallets.allWallets[1];
    expect(b.hideSettings.secretCodeHash).toBe(
      (await checkValues('oldcode1')).secretCodeHash,
    );
    closeWallet('b');
    await expect(openWallet('b', 'oldcode1')).resolves.toMatchObject({
      privateKey: HEX,
    });
  });

  it('adds hidden entries for sealed wallets restored from the vault, only with check values', () => {
    const state = walletsSlice.reducer(
      {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets: [{clientId: 'a'}],
      },
      addHiddenWalletPlaceholders({
        wallets: [
          {
            clientId: 'h',
            hideSettings: {secretCodeHash: 'x', secretCodeSalt: 'y'},
          },
          {clientId: 'no-code', hideSettings: {}},
          {
            clientId: 'a',
            hideSettings: {secretCodeHash: 'x', secretCodeSalt: 'y'},
          },
        ],
      }),
    );
    expect(state.allWallets.map(w => w.clientId)).toEqual(['a', 'h']);
    expect(state.allWallets[1]).toMatchObject({
      isHiddenPlaceholder: true,
      coins: [],
      hideSettings: {isHidden: true, secretCodeHash: 'x'},
    });
  });
});
