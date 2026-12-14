import {createSelector} from 'reselect';
import {DEFAULT_COINS} from 'dok-wallet-blockchain-networks/redux/currency/defaultCoins';

export const selectAllCurrencies = state => state.currency.currencies;

export const selectAllActiveCurrencies = createSelector(
  [selectAllCurrencies],
  currencies => {
    const activeCurrencies = currencies?.filter(item => item?.status) ?? [];
    return activeCurrencies.length ? activeCurrencies : DEFAULT_COINS;
  },
);

export const selectAllActiveCoins = createSelector(
  [selectAllCurrencies],
  currencies =>
    currencies?.filter(
      item => item?.status && item?.type?.toLowerCase() === 'coin',
    ) ?? [],
);

export const selectAllActiveTokens = createSelector(
  [selectAllCurrencies],
  currencies =>
    currencies?.filter(
      item => item?.status && item?.type?.toLowerCase() === 'token',
    ) ?? [],
);

export const selectAllCoins = state => state?.currency?.allCoins;

// Every coin-list entry the app knows (the active list, the browsable list
// and the built-in defaults). Never includes tokens the user added by hand.
export const selectListedCoins = state => [
  ...(Array.isArray(state?.currency?.currencies)
    ? state.currency.currencies
    : []),
  ...(Array.isArray(state?.currency?.allCoins) ? state.currency.allCoins : []),
  ...DEFAULT_COINS,
];
export const selectSearchAllCoins = state => state?.currency?.searchAllCoins;
export const isAskedBackedUpModal = state =>
  state?.currency?.isAskedBackedUpModal;
export const isAllCoinsAvailable = state => state?.currency?.isAllCoinAvailable;
export const isSearchAllCoinsAvailable = state =>
  state?.currency?.searchIsAllCoinAvailable;
export const isAllCoinsLoading = state => state?.currency?.allCoinsLoading;
export const isSearchAllCoinsLoading = state =>
  state?.currency?.searchAllCoinsLoading;
export const selectAllTokens = createSelector(
  [selectAllCurrencies],
  currencies =>
    currencies?.filter(item => item.type?.toLowerCase() === 'token') ?? [],
);
export const selectAllNewCoins = state => state?.currency?.newCoins;
export const getNewsMessage = state => state?.currency?.newsMessage;
export const getNewsModalVisible = state => state.currency?.newsModalVisible;

export const selectAllCoinsGroup = state => state?.currency?.allGroupCoins;
export const selectSearchAllCoinsGroup = state =>
  state?.currency?.searchAllGroupCoins;
export const isAllGroupCoinAvailable = state =>
  state?.currency?.isAllGroupCoinAvailable;
export const isSearchIsAllGroupCoinAvailable = state =>
  state?.currency?.searchIsAllGroupCoinAvailable;
export const isGroupCoinsLoading = state => state?.currency?.groupCoinsLoading;
export const isSearchAllGroupCoinsLoading = state =>
  state?.currency?.searchAllGroupCoinsLoading;

export const isAddingGroup = state => state?.currency?.isAddingGroup;
export const getCurrencyLoading = state => state?.currency?.loading;
export const getMissingCoins = state => state?.currency?.missingCoins;
