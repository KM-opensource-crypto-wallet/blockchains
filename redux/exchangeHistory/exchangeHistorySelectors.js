import {selectCurrentWalletClientId} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

// Stable fallback: a fresh []/{} per call makes useSelector warn and rerender.
// Read-only - shared by every caller.
const EMPTY_ARRAY = [];

// The list of the wallet before stays in the store until the next request.
export const selectExchangeTransactions = state =>
  (state.exchangeHistory?.walletClientId ===
    selectCurrentWalletClientId(state) &&
    state.exchangeHistory?.transactions) ||
  EMPTY_ARRAY;

export const selectExchangeHistoryMeta = state => state.exchangeHistory?.meta;

export const selectExchangeHistoryLoading = state =>
  state.exchangeHistory?.loading;

export const selectExchangeHistoryRefreshing = state =>
  state.exchangeHistory?.refreshing;

export const selectExchangeHistoryLoadingMore = state =>
  state.exchangeHistory?.loadingMore;

export const selectExchangeHistoryError = state => state.exchangeHistory?.error;

export const selectCurrentExchangeTransaction = state =>
  state.exchangeHistory?.currentTransaction;

export const selectExchangeDetailLoading = state =>
  state.exchangeHistory?.detailLoading;

// Coerced: RefreshControl's `refreshing` prop requires a strict boolean,
// and rehydrated state from before this flag existed leaves it undefined.
export const selectExchangeDetailRefreshing = state =>
  !!state.exchangeHistory?.detailRefreshing;

export const selectExchangeDetailError = state =>
  state.exchangeHistory?.detailError;
