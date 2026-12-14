import {
  authSlice,
  changePasswordSuccess,
  countFailedAttempts,
  handleAttempts,
  logInSuccess,
  logOutSuccess,
  signUpSuccess,
  vaultLocked,
  vaultUnlocked,
} from 'dok-wallet-blockchain-networks/redux/auth/authSlice';
import {
  getHasAccount,
  getIsVaultUnlocked,
} from 'dok-wallet-blockchain-networks/redux/auth/authSelectors';

// authSlice imports walletsSlice for resetWallet, which drags in every chain
// implementation; keep those off the table exactly as walletSlice.test.js does.
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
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
// authSlice → schedulePaymentSlice → notifee (native). Only the names the
// slice imports are needed; none run in these reducer-level tests.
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

const reduce = (state, action) => authSlice.reducer(state, action);
const initial = authSlice.getInitialState();

describe('authSlice hasAccount', () => {
  it('starts with no account', () => {
    expect(initial.hasAccount).toBe(false);
    expect(getHasAccount({auth: initial})).toBe(false);
  });

  it('signUpSuccess sets hasAccount and never stores a password', () => {
    const state = reduce(initial, signUpSuccess('pw'));
    expect(state.hasAccount).toBe(true);
    expect(state.isLogin).toBe(true);
    expect('password' in state).toBe(false);
    expect(getHasAccount({auth: state})).toBe(true);
  });

  it('logIn/changePassword also mark hasAccount (self-heal for old state)', () => {
    expect(reduce(initial, logInSuccess('pw')).hasAccount).toBe(true);
    expect(reduce(initial, changePasswordSuccess('pw')).hasAccount).toBe(true);
  });

  it('logOutSuccess clears hasAccount', () => {
    const state = reduce(reduce(initial, signUpSuccess()), logOutSuccess());
    expect(state.hasAccount).toBe(false);
    expect(state.isLogin).toBe(false);
    expect(getHasAccount({auth: state})).toBe(false);
  });

  it('getHasAccount ignores a stray legacy password field', () => {
    // A stale `password` can only come from an un-migrated blob; the migrator
    // is what turns it into hasAccount. It must never make routing decisions.
    expect(getHasAccount({auth: {...initial, password: 'pw'}})).toBe(false);
  });

  it('tracks the in-session vault unlock flag and clears it on logout', () => {
    expect(getIsVaultUnlocked({auth: initial})).toBe(false);
    const unlocked = reduce(initial, vaultUnlocked());
    expect(getIsVaultUnlocked({auth: unlocked})).toBe(true);
    expect(getIsVaultUnlocked({auth: reduce(unlocked, vaultLocked())})).toBe(
      false,
    );
    expect(getIsVaultUnlocked({auth: reduce(unlocked, logOutSuccess())})).toBe(
      false,
    );
  });
});

// Wrong passwords are counted in a row since the last successful sign-in.
// The device clock plays no part: moving it forward or back changes nothing.
describe('failed login attempts', () => {
  const NOW = 1_800_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runAttempt = async auth => {
    const dispatch = jest.fn(action =>
      typeof action === 'function' ? Promise.resolve() : action,
    );
    await handleAttempts()(dispatch, () => ({auth}), undefined);
    return dispatch.mock.calls.map(([action]) => action?.type).filter(Boolean);
  };

  it('counts every failure, whatever time it carries', () => {
    expect(countFailedAttempts([])).toBe(0);
    expect(countFailedAttempts([NOW - 30 * DAY, NOW - 1000, NOW + DAY])).toBe(
      3,
    );
    expect(countFailedAttempts(undefined)).toBe(0);
  });

  it('recordFailureAttempts adds one entry and drops none by age', () => {
    const state = {...initial, attempts: [NOW - 30 * DAY, NOW + DAY]};
    const next = reduce(state, authSlice.actions.recordFailureAttempts());
    expect(next.attempts).toEqual([NOW - 30 * DAY, NOW + DAY, NOW]);
  });

  it('wipes on the fifth wrong password in a row', async () => {
    let auth = {...initial};
    for (let attempt = 1; attempt <= 4; attempt++) {
      const types = await runAttempt(auth);
      expect(types).not.toContain('wallets/resetWallet');
      expect(types).toContain('auth/recordFailureAttempts');
      auth = reduce(auth, authSlice.actions.recordFailureAttempts());
    }
    expect(await runAttempt(auth)).toContain('wallets/resetWallet');
  });

  it('warns before the last attempt', async () => {
    const auth = {...initial, attempts: [NOW, NOW, NOW]};
    expect(await runAttempt(auth)).toContain('auth/setLastAttempt');
  });

  it('moving the clock does not give more guesses', async () => {
    // Four failures long ago, or stamped in the future: still four failures.
    for (const stamp of [NOW - 30 * DAY, NOW + 30 * DAY]) {
      const auth = {...initial, attempts: [stamp, stamp, stamp, stamp]};
      expect(await runAttempt(auth)).toContain('wallets/resetWallet');
    }
  });

  it('a successful sign-in starts the count again', async () => {
    const failed = {...initial, attempts: [NOW, NOW, NOW, NOW]};
    const signedIn = reduce(failed, logInSuccess());
    expect(signedIn.attempts).toEqual([]);
    expect(signedIn.lastAttempt).toBe(false);
    expect(await runAttempt(signedIn)).not.toContain('wallets/resetWallet');
  });
});
