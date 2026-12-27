import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {showToast} from 'utils/toast';

// Wrong passwords in a row since the last successful sign-in (logInSuccess
// and resetAttempts empty the list). The count does not depend on the device
// clock: a time window could be reopened by changing the clock, which would
// allow any number of guesses. The stored values are the times of the
// failures, kept as a record only.
export const countFailedAttempts = attempts =>
  Array.isArray(attempts) ? attempts.length : 0;

/**
 * One more wrong password with "Wallet Reset on Failure" on. Answers
 * `{isWipeDue: true}` when it was the last one: the app then removes everything
 * (mobile wipeAccountAndRestart, web deleteAllData). Nothing is removed here,
 * because that needs the install id and the connected sites. That takes a few
 * seconds, so it is noted first (`isWipeDue`, saved): closing the app in that
 * time gives no other guess, the next start goes on with the wipe.
 */
export const handleAttempts = createAsyncThunk(
  'auth/handleAttempts',
  async (payload, thunkAPI) => {
    try {
      const currentState = thunkAPI.getState();
      const {
        auth: {attempts, maxAttempt},
      } = currentState;
      const threshold = maxAttempt - 1;
      // Every failure since the last successful sign-in counts, whenever it
      // happened: a successful sign-in is what starts the count again.
      const failureCount = countFailedAttempts(attempts);
      const attemptsLeft = threshold - failureCount;

      if (attemptsLeft <= 0) {
        thunkAPI.dispatch(setWipeDue());
        showToast({
          type: 'warningToast',
          title: 'Wallet Deleted',
          message: 'Too many failed login attempts',
        });
        return {isWipeDue: true};
      } else {
        if (attemptsLeft === 1) {
          thunkAPI.dispatch(setLastAttempt(true));
        }
        thunkAPI.dispatch(recordFailureAttempts());
        showToast({
          type: 'warningToast',
          title: 'Invalid password',
          message: `${attemptsLeft} Attempts left`,
        });
      }
      thunkAPI.dispatch(loadingOff());
    } catch (error) {
      console.error('Error while counting a wrong password: ', error);
      thunkAPI.dispatch(loadingOff());
    }
  },
);
const initialState = {
  isLogin: false,
  // Whether onboarding created an account. Routing reads this; the password
  // itself is never stored anywhere — "correct password" means the vault key
  // unwrapped (security/vault.js).
  hasAccount: false,
  // Set by the app after the vault unlocks (never persisted; see
  // AUTH_PERSIST_BLACKLIST). Gates work that needs key material (WalletConnect
  // init, signing) until the user has unlocked in this session.
  isVaultUnlocked: false,
  loading: false,
  error: null,
  fingerprintAuth: false,
  lastUpdateCheckTimestamp: null,
  attempts: [],
  maxAttempt: 5,
  lastAttempt: false,
  isWipeDue: false,
};

export const authSlice = createSlice({
  name: 'auth',
  initialState: initialState,
  reducers: {
    signUpSuccess: state => {
      state.hasAccount = true;
      state.isLogin = true;
      state.loading = false;
    },
    logInSuccess: state => {
      // Self-heal for accounts persisted before `hasAccount` existed.
      state.hasAccount = true;
      state.isLogin = true;
      // Any successful login (password or biometric) clears failed attempts.
      state.attempts = [];
      state.lastAttempt = false;
    },
    changePasswordSuccess: state => {
      state.hasAccount = true;
      state.isLogin = true;
    },
    logOutSuccess: state => {
      state.isLogin = false;
      state.hasAccount = false;
      state.isVaultUnlocked = false;
    },
    vaultUnlocked: state => {
      state.isVaultUnlocked = true;
    },
    vaultLocked: state => {
      state.isVaultUnlocked = false;
    },
    fingerprintAuthSuccess: (state, action) => {
      state.fingerprintAuth = action.payload;
    },
    fingerprintAuthOut: state => {
      state.fingerprintAuth = false;
    },
    loadingOn: state => {
      state.loading = true;
    },
    loadingOff: state => {
      state.loading = false;
    },
    setLastUpdateCheckTimestamp(state, {payload}) {
      state.lastUpdateCheckTimestamp = payload;
    },
    recordFailureAttempts: state => {
      if (!Array.isArray(state.attempts)) {
        state.attempts = [];
      }
      // One entry per failure; nothing is dropped by age.
      state.attempts.push(Date.now());
    },
    resetAttempts: state => {
      state.attempts = [];
      state.lastAttempt = false;
    },
    setLastAttempt: (state, {payload}) => {
      state.lastAttempt = payload;
    },
    // Never taken back: only the wipe ends it, together with everything else.
    setWipeDue: state => {
      state.isWipeDue = true;
    },
  },
  extraReducers: builder => {
    builder
      // when handleAttempts is triggered
      .addCase(handleAttempts.pending, state => {
        state.loading = true;
        state.error = null;
      })

      // when all logic inside handleAttempts finishes
      .addCase(handleAttempts.fulfilled, (state, action) => {
        state.loading = false;
      })

      // if thunk throws an error
      .addCase(handleAttempts.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error?.message || 'Failed to handle attempts';
      });
  },
});

export const {
  signUpSuccess,
  logInSuccess,
  changePasswordSuccess,
  logOutSuccess,
  vaultUnlocked,
  vaultLocked,
  fingerprintAuthSuccess,
  fingerprintAuthOut,
  loadingOn,
  loadingOff,
  setLastUpdateCheckTimestamp,
  recordFailureAttempts,
  resetAttempts,
  setLastAttempt,
  setWipeDue,
} = authSlice.actions;
