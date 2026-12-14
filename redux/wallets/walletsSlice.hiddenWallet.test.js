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
  revealHiddenWallet,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {
  closeWallet,
  isWalletKeyOpen,
  isWalletSealed,
  resetHiddenWalletVault,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';

const HEX = '0x' + '7'.repeat(64);
const makeStore = allWallets =>
  configureStore({
    reducer: {wallets: walletsSlice.reducer},
    middleware: gdm => gdm({serializableCheck: false}),
    preloadedState: {
      wallets: {
        ...walletsSlice.reducer(undefined, {type: '@@init'}),
        allWallets,
        currentWalletClientId: 'a',
      },
    },
  });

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
        hideSettings: {
          isHidden: true,
          secretCodeSalt: 's',
          secretCodeHash: 'h',
        },
      },
    ]);
    await store
      .dispatch(revealHiddenWallet({clientId: 'b', code: 'abc'}))
      .unwrap();
    expect(isWalletSealed('b')).toBe(true);
    expect(isWalletKeyOpen('b')).toBe(true);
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
