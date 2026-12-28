import {createSlice} from '@reduxjs/toolkit';

const state = {
  localCurrency: 'USD',
  notifications: {
    received: true,
    sent: true,
  },
  fingerprint: false,
  lockTime: 0,
  chatsOptions: false,
  searchInHomeScreen: true,
  isWalletReset: false,
  isCustomDerivedChecked: false,
  walletsSortOption: 'default',
  hideSmallTransactions: true,
  errorReporting: null,
};

export const settingsSlice = createSlice({
  name: 'settings',
  initialState: state,
  reducers: {
    setLocalCurrency(state, {payload}) {
      state.localCurrency = payload;
    },
    updateReceived(state, {payload}) {
      state.notifications.received = payload;
    },
    updateSent(state, {payload}) {
      state.notifications.sent = payload;
    },
    updateFingerprint(state, {payload}) {
      state.fingerprint = payload;
    },
    updateChatOptions(state, {payload}) {
      state.chatsOptions = payload;
    },
    updateSearchInHomeScreen(state, {payload}) {
      state.searchInHomeScreen = payload;
    },
    updateCustomDerivedChecked(state, {payload}) {
      state.isCustomDerivedChecked = payload;
    },
    updateLockTime(state, {payload}) {
      const number = Number(payload);
      const validNumber = isNaN(number) ? 0 : number;
      state.lockTime = validNumber;
    },
    setResetWallet(state, {payload}) {
      state.isWalletReset = payload;
    },
    setWalletsSortOption(state, {payload}) {
      state.walletsSortOption = payload;
    },
    setHideSmallTransactions(state, {payload}) {
      state.hideSmallTransactions = payload;
    },
    setErrorReporting(state, {payload}) {
      state.errorReporting = payload;
    },
  },
});

export const {
  setLocalCurrency,
  updateReceived,
  updateSent,
  updateFingerprint,
  updateLockTime,
  updateChatOptions,
  updateSearchInHomeScreen,
  setResetWallet,
  setWalletsSortOption,
  updateCustomDerivedChecked,
  setHideSmallTransactions,
  setErrorReporting,
} = settingsSlice.actions;
