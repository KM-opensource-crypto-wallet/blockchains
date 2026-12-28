import {createSelector} from '@reduxjs/toolkit';
import {
  isWalletHiddenAndLocked,
  selectAllWallets,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

// Stable fallback: a fresh []/{} per call makes useSelector warn and rerender.
// Read-only - shared by every caller.
const EMPTY_ARRAY = [];

// A scan names its wallet and shows its coins: nothing of it is shown once the
// wallet is hidden or deleted.
const getShownScan = state => {
  const scan = state.coinSync;
  if (!scan?.syncingWalletClientId) {
    return scan;
  }
  const wallet = selectAllWallets(state)?.find(
    item => item?.clientId === scan.syncingWalletClientId,
  );
  return wallet && !isWalletHiddenAndLocked(wallet) ? scan : null;
};

// Basic selectors
export const selectCoinSyncStatus = state =>
  getShownScan(state)?.status || 'idle';

export const selectCoinsWithBalance = state =>
  getShownScan(state)?.coinsWithBalance || EMPTY_ARRAY;

export const selectTotalCoins = state => getShownScan(state)?.totalCoins || 0;

export const selectScannedCoins = state =>
  getShownScan(state)?.scannedCoins || 0;

export const selectCurrentSyncingCoin = state =>
  getShownScan(state)?.currentSyncingCoin || null;

export const selectSyncingWalletName = state =>
  getShownScan(state)?.syncingWalletName || null;

// clientId of the wallet the current/last scan belongs to - may differ from
// the current wallet (a scan can be started from another wallet's Edit
// screen). Null when no scan is attached (idle promo banner).
export const selectSyncingWalletClientId = state =>
  getShownScan(state)?.syncingWalletClientId || null;

export const selectIsFetching = state =>
  getShownScan(state)?.status === 'fetching';

export const selectIsCreatingWallets = state =>
  getShownScan(state)?.status === 'creating_wallets';

export const selectIsSyncing = state =>
  getShownScan(state)?.status === 'syncing' ||
  getShownScan(state)?.status === 'creating_wallets' ||
  getShownScan(state)?.status === 'fetching';

// What a finished scan could not check; '' when it checked all.
export const selectUncheckedNote = state => {
  const scan = getShownScan(state);
  return scan?.status === 'completed' && scan.uncheckedCoins
    ? `${scan.uncheckedCoins} of ${scan.totalCoins} coins could not be checked: their networks did not answer. You can scan again.`
    : '';
};

// Count of selected coins
export const selectSelectedCount = createSelector(
  [selectCoinsWithBalance],
  coins => coins.filter(c => c.isSelected).length,
);

// Total coins with balance count
export const selectCoinsWithBalanceCount = createSelector(
  [selectCoinsWithBalance],
  coins => coins.length,
);

// Progress selector
export const selectCoinSyncProgress = createSelector(
  [selectTotalCoins, selectScannedCoins],
  (totalCoins, scannedCoins) => ({
    totalCoins,
    completedCoins: scannedCoins,
  }),
);

// Widget visibility selector
export const selectShouldShowWidget = createSelector(
  [selectCoinSyncStatus],
  status =>
    status === 'syncing' ||
    status === 'creating_wallets' ||
    status === 'fetching',
);

// Selector for widget display data
export const selectWidgetData = createSelector(
  [selectCoinSyncProgress, selectCurrentSyncingCoin, selectCoinSyncStatus],
  (progress, currentCoin, status) => ({
    ...progress,
    currentCoinName: currentCoin?.name || '',
    currentCoinSymbol: currentCoin?.symbol || '',
    currentCoinIcon: currentCoin?.icon || '',
    isCreatingWallets: status === 'creating_wallets',
    isSyncing:
      status === 'syncing' ||
      status === 'creating_wallets' ||
      status === 'fetching',
    isFetching: status === 'fetching',
  }),
);
