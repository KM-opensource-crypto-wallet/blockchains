import {
  authSlice,
  changePasswordSuccess,
  countFailedAttempts,
  handleAttempts,
  logInSuccess,
  logOutSuccess,
  resetAttempts,
  setWipeDue,
  signUpSuccess,
  vaultLocked,
  vaultUnlocked,
} from 'dok-wallet-blockchain-networks/redux/auth/authSlice';
import {
  getHasAccount,
  getIsVaultUnlocked,
  getIsWipeDue,
} from 'dok-wallet-blockchain-networks/redux/auth/authSelectors';
import {AUTH_PERSIST_BLACKLIST} from 'dok-wallet-blockchain-networks/redux/storage/persistTransforms';

jest.mock('utils/toast', () => ({showToast: jest.fn()}));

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
    const dispatch = jest.fn(action => action);
    const {payload} = await handleAttempts()(
      dispatch,
      () => ({auth}),
      undefined,
    );
    return {
      types: dispatch.mock.calls.map(([action]) => action?.type),
      isWipeDue: !!payload?.isWipeDue,
    };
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

  it('asks for the wipe on the fifth wrong password in a row', async () => {
    let auth = {...initial};
    for (let attempt = 1; attempt <= 4; attempt++) {
      const {types, isWipeDue} = await runAttempt(auth);
      expect(isWipeDue).toBe(false);
      expect(types).toContain('auth/recordFailureAttempts');
      auth = reduce(auth, authSlice.actions.recordFailureAttempts());
    }
    expect((await runAttempt(auth)).isWipeDue).toBe(true);
  });

  it('notes the wipe before anything else, and only the wipe ends it', async () => {
    const auth = {...initial, attempts: [NOW, NOW, NOW, NOW]};
    const {types} = await runAttempt(auth);
    expect(types.filter(type => !type.startsWith('auth/handle'))[0]).toBe(
      'auth/setWipeDue',
    );
    expect(getIsWipeDue({auth})).toBe(false);
    const due = [setWipeDue(), resetAttempts(), logInSuccess()].reduce(
      reduce,
      auth,
    );
    expect(getIsWipeDue({auth: due})).toBe(true);
    expect(AUTH_PERSIST_BLACKLIST).not.toContain('isWipeDue');
  });

  it('removes nothing itself and keeps the count', async () => {
    const auth = {...initial, attempts: [NOW, NOW, NOW, NOW]};
    const {types} = await runAttempt(auth);
    expect(types.filter(type => !type.startsWith('auth/'))).toEqual([]);
    expect(types).not.toContain('auth/resetAttempts');
    expect(types).not.toContain('auth/logOutSuccess');
  });

  it('warns before the last attempt', async () => {
    const auth = {...initial, attempts: [NOW, NOW, NOW]};
    expect((await runAttempt(auth)).types).toContain('auth/setLastAttempt');
  });

  it('moving the clock does not give more guesses', async () => {
    // Four failures long ago, or stamped in the future: still four failures.
    for (const stamp of [NOW - 30 * DAY, NOW + 30 * DAY]) {
      const auth = {...initial, attempts: [stamp, stamp, stamp, stamp]};
      expect((await runAttempt(auth)).isWipeDue).toBe(true);
    }
  });

  it('a successful sign-in starts the count again', async () => {
    const failed = {...initial, attempts: [NOW, NOW, NOW, NOW]};
    const signedIn = reduce(failed, logInSuccess());
    expect(signedIn.attempts).toEqual([]);
    expect(signedIn.lastAttempt).toBe(false);
    expect((await runAttempt(signedIn)).isWipeDue).toBe(false);
  });
});
