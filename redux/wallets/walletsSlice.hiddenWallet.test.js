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
  clearWalletSecrets,
  findHiddenWalletByCode,
  findSecretCodeProblem,
  forgetMissingAddresses,
  hideWalletWithCode,
  refreshCoins,
  refreshCurrentCoin,
  rehideWalletsOnBackground,
  revealHiddenWallet,
  setCurrentWalletClientId,
  setWalletRevealed,
  walletsSlice,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {selectMissingAddresses} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  closeWallet,
  isWalletKeyOpen,
  isWalletSealed,
  openWallet,
  resetHiddenWalletVault,
  sealWallet,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import {
  extractVaultPayload,
  stripWalletSecrets,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';
import {
  fetchCoinByChainAPI,
  fetchCurrenciesAPI,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {addCustomDeriveAddressToWallet} from 'myWallet/wallet.service';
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

  // At sign-in its keys were still sealed, so the reset could not be done then.
  it('privacy mode goes back to the first address when it is revealed', async () => {
    const keyOf = i => '0x' + String(i).repeat(64);
    const addresses = [1, 2].map(i => ({
      address: `0x${i}`,
      privateKey: keyOf(i),
      derivePath: `m/44'/60'/0'/0/${i - 1}`,
    }));
    const withPrivacy = {
      clientId: 'b',
      walletName: 'Savings',
      phrase: 'p b',
      privacyMode: true,
      coins: [
        {
          _id: 'eth',
          chain_name: 'ethereum',
          symbol: 'ETH',
          type: 'coin',
          ...addresses[1],
          deriveAddresses: addresses,
        },
      ],
    };
    const {wallets} = extractVaultPayload([withPrivacy]);
    await sealWallet('b', wallets.b, 'code12');
    closeWallet('b');
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      {
        ...stripWalletSecrets(withPrivacy),
        hideSettings: await checkValues('code12'),
      },
    ]);
    await store
      .dispatch(revealHiddenWallet({clientId: 'b', code: 'code12'}))
      .unwrap();
    expect(store.getState().wallets.allWallets[1].coins[0]).toMatchObject({
      address: '0x1',
      privateKey: keyOf(1),
    });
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

  // For the Home page: only while the wallet is open, until the user closed it.
  it('names its missing addresses only while it is open', async () => {
    const missingAddresses = [
      {chain_name: 'ethereum', derivePath: "m/44'/60'/7'/0/0"},
    ];
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      {
        clientId: 'b',
        walletName: 'Savings',
        privateKey: HEX,
        coins: [],
        hideSettings: await checkValues('code12'),
        missingAddresses,
      },
    ]);
    const named = () => selectMissingAddresses(store.getState());
    const open = async () => {
      await store
        .dispatch(revealHiddenWallet({clientId: 'b', code: 'code12'}))
        .unwrap();
      store.dispatch(setCurrentWalletClientId('b'));
    };
    const hide = () =>
      store.dispatch(setWalletRevealed({clientId: 'b', isHidden: true}));
    const forget = () =>
      store.dispatch(forgetMissingAddresses({clientId: 'b'}));

    expect(named()).toBeUndefined();
    await open();
    expect(named()).toEqual(missingAddresses);
    hide();
    expect(named()).toBeUndefined();
    // Nobody has read them.
    forget();
    await open();
    expect(named()).toEqual(missingAddresses);
    forget();
    expect(named()).toBeUndefined();
    hide();
    await open();
    expect(named()).toBeUndefined();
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

  // Web takes the keys out of memory when it locks. Checking a code takes about
  // a second, so the lock can come in between.
  describe('locked while the code is checked', () => {
    const lock = store => {
      store.dispatch(clearWalletSecrets());
      resetHiddenWalletVault();
    };

    it('the keys of a sealed wallet stay out of memory', async () => {
      const hideSettings = await checkValues('abcde');
      await sealWallet('b', KEY_ENTRY, 'abcde');
      closeWallet('b');
      const store = makeStore([
        {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
        {clientId: 'b', walletName: 'Savings', coins: [], hideSettings},
      ]);
      const revealed = store.dispatch(
        revealHiddenWallet({clientId: 'b', code: 'abcde'}),
      );
      lock(store);
      await expect(revealed.unwrap()).rejects.toMatchObject({
        message: 'The wallet was locked. Sign in and try again.',
      });
      expect(JSON.stringify(store.getState().wallets)).not.toContain(HEX);
      expect(store.getState().wallets.areKeysCleared).toBe(true);
      expect(store.getState().wallets.allWallets[1].hideSettings.isHidden).toBe(
        true,
      );
      expect(isWalletKeyOpen('b')).toBe(false);
    });

    it('also when it is rebuilt from its phrase or key', async () => {
      const hideSettings = await checkValues('abcde');
      await sealWallet('h', KEY_ENTRY, 'abcde');
      closeWallet('h');
      let answer;
      fetchCoinByChainAPI.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            answer = () =>
              resolve({
                _id: 'eth',
                chain_name: 'ethereum',
                symbol: 'ETH',
                type: 'coin',
              });
          }),
      );
      const store = makeStore([
        {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
      ]);
      store.dispatch(
        addHiddenWalletPlaceholders({wallets: [{clientId: 'h', hideSettings}]}),
      );
      const revealed = store.dispatch(
        revealHiddenWallet({clientId: 'h', code: 'abcde'}),
      );
      while (!answer) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      lock(store);
      answer();
      await expect(revealed.unwrap()).rejects.toMatchObject({
        message: 'The wallet was locked. Sign in and try again.',
      });
      expect(JSON.stringify(store.getState().wallets)).not.toContain(HEX);
      expect(isWalletKeyOpen('h')).toBe(false);
    });

    it('a wallet hidden before sealing existed stays hidden', async () => {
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
      const revealed = store.dispatch(
        revealHiddenWallet({clientId: 'b', code: 'abcde'}),
      );
      lock(store);
      await expect(revealed.unwrap()).rejects.toMatchObject({
        message: 'The wallet was locked. Sign in and try again.',
      });
      expect(store.getState().wallets.allWallets[1].hideSettings.isHidden).toBe(
        true,
      );
      expect(isWalletKeyOpen('b')).toBe(false);
    });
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

  it('a restored hidden wallet gets the addresses with a path of the user back', async () => {
    const PATH = "m/44'/60'/7'/0/0";
    const account = {address: '0x7', privateKey: 'pk-7', derivePath: PATH};
    const hideSettings = await checkValues('abcde');
    await sealWallet(
      'h',
      {phrase: 'words', deriveKeys: {evm: {[PATH]: 'pk-7'}}},
      'abcde',
    );
    closeWallet('h');
    fetchCurrenciesAPI.mockResolvedValueOnce({
      data: {
        data: [
          {_id: 'eth', chain_name: 'ethereum', symbol: 'ETH', type: 'coin'},
        ],
      },
    });
    addCustomDeriveAddressToWallet.mockResolvedValueOnce({account});
    const store = makeStore([
      {clientId: 'a', walletName: 'Main', phrase: 'p a', coins: []},
    ]);
    store.dispatch(
      addHiddenWalletPlaceholders({wallets: [{clientId: 'h', hideSettings}]}),
    );
    await store
      .dispatch(revealHiddenWallet({clientId: 'h', code: 'abcde'}))
      .unwrap();
    expect(
      store.getState().wallets.allWallets[1].coins[0].deriveAddresses,
    ).toEqual([
      {address: '0xrebuilt', privateKey: 'pk'},
      {...account, isCustom: true},
    ]);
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

describe('findHiddenWalletByCode', () => {
  const walletsNow = async () =>
    makeStore([
      {clientId: 'a', walletName: 'Main wallet', phrase: 'p a', coins: []},
      {
        clientId: 'b',
        walletName: 'Savings',
        coins: [],
        hideSettings: await checkValues('code12'),
      },
    ]).getState();
  const findAll = async (state, codes) => {
    const results = [];
    for (const code of codes) {
      results.push(await findHiddenWalletByCode(state, code));
    }
    return results;
  };
  const guesses = count => Array.from({length: count}, (_, i) => `${i}guess`);

  afterEach(() => Date.now.mockRestore());

  it('stops looking after ten wrong codes, and looks again later', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1e13);
    const state = await walletsNow();
    const tries = await findAll(state, guesses(10));
    expect(tries.some(({isLimited}) => isLimited)).toBe(false);
    expect(await findHiddenWalletByCode(state, 'code12')).toMatchObject({
      matched: false,
      isLimited: true,
    });
    Date.now.mockReturnValue(1e13 + 5 * 60 * 1000);
    expect(await findHiddenWalletByCode(state, 'code12')).toMatchObject({
      matched: true,
      clientId: 'b',
    });
  });

  it('lets the last code it counts be typed to its end', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1.4e13);
    const state = await walletsNow();
    await findAll(state, [...guesses(9), 'code']);
    expect(await findHiddenWalletByCode(state, 'other1')).toMatchObject({
      isLimited: true,
    });
    await findAll(state, ['code1']);
    expect(await findHiddenWalletByCode(state, 'code12')).toMatchObject({
      matched: true,
      clientId: 'b',
    });
  });

  it('counts each guess that goes back to one beginning', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1.5e13);
    const state = await walletsNow();
    await findAll(
      state,
      guesses(10).flatMap(guess => ['summer', `summer${guess}`]),
    );
    expect(await findHiddenWalletByCode(state, 'code12')).toMatchObject({
      isLimited: true,
    });
  });

  it('counts guesses a wallet was named after', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1.6e13);
    for (const walletName of guesses(10)) {
      const state = makeStore([
        {clientId: 'a', walletName, phrase: 'p a', coins: []},
      ]).getState();
      await findHiddenWalletByCode(state, walletName);
    }
    expect(
      (await findHiddenWalletByCode(await walletsNow(), 'code12')).isLimited,
    ).toBe(true);
  });

  it('forgets the codes with the keys when the wallet locks', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1.8e13);
    const state = await walletsNow();
    await findAll(state, guesses(10));
    resetHiddenWalletVault();
    expect(await findHiddenWalletByCode(state, 'code12')).toMatchObject({
      matched: true,
    });
  });

  it('has the same limit where a wallet gets its code', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1.7e13);
    const state = await walletsNow();
    expect(await findSecretCodeProblem(state, 'code12', 'a')).toMatch(
      /already used/,
    );
    expect(await findSecretCodeProblem(state, 'code12', 'b')).toBeNull();
    for (const guess of guesses(9)) {
      await findSecretCodeProblem(state, guess, 'a');
    }
    expect(await findSecretCodeProblem(state, 'code12', 'a')).toMatch(
      /Too many tries/,
    );
  });

  it('counts a code that is still being typed, or comes again, once', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(2e13);
    const state = await walletsNow();
    const typed = 'my long code 12';
    await findAll(
      state,
      Array.from({length: 11}, (_, i) => typed.slice(0, 5 + i)),
    );
    await findAll(state, Array(11).fill('main w'));
    expect(await findHiddenWalletByCode(state, 'code12')).toMatchObject({
      matched: true,
    });
  });
});
