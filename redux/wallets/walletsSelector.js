import {
  getHederaLedgerAddress,
  isHederaUnactivated,
  generateUniqueKeyForChain,
  isBitcoinChain,
} from 'dok-wallet-blockchain-networks/helper';
import {getTransferData} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {createSelector} from '@reduxjs/toolkit';
import dayjs from 'dayjs';
import {BATCH_DELEGATION_NOTICE_ADDRESSES} from 'dok-wallet-blockchain-networks/config/config';

// Stable fallbacks so selectors don't hand useSelector a fresh []/{} every
// call. Treat both as read-only - they are shared by every selector below.
const EMPTY_ARRAY = [];
const EMPTY_OBJECT = {};

export const selectAllWallets = state => {
  return state.wallets?.allWallets;
};

export const isWalletHiddenAndLocked = wallet =>
  !wallet?.walletName || !!wallet?.hideSettings?.isHidden;

// Memoized: these build new arrays, so without createSelector every call
// returns a fresh reference and useSelector re-renders on unrelated updates.
export const selectVisibleWallets = createSelector(
  [selectAllWallets],
  allWallets =>
    (allWallets || []).filter(wallet => !isWalletHiddenAndLocked(wallet)),
);

// Names of the wallets the user can see. Name checks and default names use
// these only, so a hidden wallet's name never shows up in a message and a
// hidden wallet is never counted.
export const selectVisibleWalletNames = createSelector(
  [selectVisibleWallets],
  wallets => wallets.map(wallet => wallet?.walletName).filter(Boolean),
);

// Extra EVM/Tron/Solana addresses are derived from the recovery phrase, so a
// wallet imported with a private key has none to offer.
export const canDeriveAddresses = wallet =>
  Boolean(wallet?.phrase) && !wallet?.isImportWalletWithPrivateKey;

export const selectDerivableWallets = createSelector(
  [selectVisibleWallets],
  visibleWallets => visibleWallets.filter(canDeriveAddresses),
);

export const selectAllWalletName = createSelector(
  [selectAllWallets],
  allWallets => allWallets.map(item => item?.walletName),
);

export const selectCurrentWalletClientId = state =>
  state.wallets?.currentWalletClientId;

export const selectCurrentWallet = state => {
  const allWallets = state.wallets?.allWallets || [];
  return (
    allWallets.find(
      wallet => wallet?.clientId === state.wallets?.currentWalletClientId,
    ) || null
  );
};

export const getSelectedNftChain = state => {
  const selectedWallet = selectCurrentWallet(state);
  return selectedWallet?.selectedNftChain || 'Ethereum';
};

export const getSelectedNftData = state => {
  const selectedWallet = selectCurrentWallet(state);
  const selectedNftChain = selectedWallet?.selectedNftChain || 'Ethereum';
  const nft = selectedWallet?.nft || {};
  return nft[`${selectedNftChain}_data`] || EMPTY_ARRAY;
};

export const getSelectedNftLoading = state => {
  const selectedWallet = selectCurrentWallet(state);
  const selectedNftChain = selectedWallet?.selectedNftChain || 'Ethereum';
  const nft = selectedWallet?.nft || {};
  return nft[`${selectedNftChain}_loading`] || false;
};

export const getSelectedNftAvailable = state => {
  const selectedWallet = selectCurrentWallet(state);
  const selectedNftChain = selectedWallet?.selectedNftChain || 'Ethereum';
  const nft = selectedWallet?.nft || {};
  return nft[`${selectedNftChain}_available`] || false;
};

export const getSelectedNft = state => {
  const selectedWallet = selectCurrentWallet(state);
  return selectedWallet?.selectedNft || EMPTY_OBJECT;
};

export const isImportWalletWithPrivateKey = state => {
  const currentWallet = selectCurrentWallet(state);
  return !!currentWallet?.isImportWalletWithPrivateKey;
};

export const selectWalletChainName = state => {
  const currentWallet = selectCurrentWallet(state);
  return currentWallet?.chain_name;
};

export const selectCurrentWalletSortOption = state => {
  const currentWallet = selectCurrentWallet(state);
  return currentWallet?.coinsSortOption || 'default';
};

export const selectCoinsForCurrentWallet = state => {
  const currentWallet = selectCurrentWallet(state);
  return currentWallet?.coins || EMPTY_ARRAY;
};

// Select coins in the wallet
export const selectUserCoins = createSelector(
  [selectCoinsForCurrentWallet],
  coins => coins.filter(coin => coin?.isInWallet),
);

export const selectAllCoinSymbol = createSelector(
  [selectCoinsForCurrentWallet],
  coins => coins.map(item => generateUniqueKeyForChain(item)),
);

export const selectAllCoinWithIsInWalletSymbol = createSelector(
  [selectCoinsForCurrentWallet],
  coins =>
    coins.reduce(
      (obj, item) =>
        Object.assign(obj, {
          [generateUniqueKeyForChain(item)]: item?.isInWallet,
        }),
      {},
    ),
);

export const checkIsNativeCoinAvailable = state => {
  const currentCoin = selectCurrentCoin(state);
  const allCoins = selectUserCoins(state);
  if (currentCoin?.type === 'token') {
    return !!allCoins.find(
      item =>
        item.symbol === currentCoin?.chain_symbol &&
        item.chain_name === currentCoin?.chain_name,
    );
  } else {
    return true;
  }
};

export const countTotalAssets = state => {
  const coins = selectCoinsForCurrentWallet(state);
  let totalAsset = 0;
  coins.forEach(coin => {
    if (coin?.isInWallet) {
      const totalCourseNumber = isNaN(Number(coin.totalCourse))
        ? 0
        : Number(coin.totalCourse);
      totalAsset += totalCourseNumber;
    }
  });
  return totalAsset.toFixed(2);
};

export const getBalanceForNativeCoin = state => {
  const transferData = getTransferData(state);
  const currentCoin = transferData?.currentCoin;
  let amount;
  if (currentCoin?.type === 'token') {
    const allCoins = selectUserCoins(state);
    const foundNativeCoin = allCoins.find(
      item =>
        item.symbol === currentCoin?.chain_symbol &&
        item.chain_name === currentCoin?.chain_name,
    );
    amount = foundNativeCoin?.totalAmount || 0;
  } else {
    amount = currentCoin?.totalAmount;
  }
  return amount || 0;
};
// Select supported coins not in the wallet
export const selectOtherCoins = createSelector(
  [selectCoinsForCurrentWallet],
  coins => coins.filter(coin => !coin?.isInWallet),
);

export const selectAllCoins = state => {
  return selectCoinsForCurrentWallet(state);
};

export const selectAllCoinsAcrossWallet = createSelector(
  [selectAllWallets],
  allWallets => {
    let allCoins = [];
    allWallets.forEach(item => {
      if (Array.isArray(item.coins)) {
        allCoins = [...allCoins, ...item.coins];
      }
    });
    return allCoins;
  },
);

export const selectAllCoinsWalletByMnemonic = state => {
  const allWallets = Array.isArray(state.wallets?.allWallets)
    ? state.wallets?.allWallets
    : [];
  for (let item of allWallets) {
    if (Array.isArray(item.coins) && item.phrase) {
      return item.coins;
    }
  }
  return EMPTY_ARRAY;
};

export const getCoinsOptions = createSelector(
  [selectAllWallets],
  allWallets => {
    const alreadyIncluded = [];
    const dropDownData = [];

    for (let i = 0; i < allWallets.length; i++) {
      const tempWallet = allWallets[i];
      const allCoins = tempWallet?.coins;
      for (let j = 0; j < allCoins?.length; j++) {
        const currentCoin = allCoins[j];
        const key = currentCoin?.chain_name + '_' + currentCoin.symbol;
        if (!currentCoin?.isInWallet || alreadyIncluded.includes(key)) {
          continue;
        }
        alreadyIncluded.push(key);
        dropDownData.push({
          value: `${currentCoin?.chain_name}_${currentCoin.symbol}`,
          options: {
            title: currentCoin.name,
            symbol: currentCoin.symbol,
            decimal: currentCoin.decimal,
            currencyRate: currentCoin.currencyRate,
            chain_symbol: currentCoin.chain_symbol,
            contract_address: currentCoin.contractAddress,
            icon: currentCoin.icon,
            chain_name: currentCoin?.chain_name,
            chain_display_name:
              currentCoin.type === 'token' ||
              isBitcoinChain(currentCoin?.chain_name)
                ? currentCoin?.chain_display_name
                : '',
          },
          label: currentCoin.name,
        });
      }
    }
    return dropDownData;
  },
);

export const getUserCoinsOptions = createSelector(
  [selectCurrentWallet],
  currentWallet => {
    const alreadyIncluded = [];
    const dropDownData = [];

    const allCoins = currentWallet?.coins;
    for (let j = 0; j < allCoins?.length; j++) {
      const currentCoin = allCoins[j];
      const key = currentCoin?.chain_name + '_' + currentCoin.symbol;
      // Buy/sell/OTC providers need a Hedera account id, which only exists
      // after the first deposit.
      if (
        alreadyIncluded.includes(key) ||
        !currentCoin?.isInWallet ||
        isHederaUnactivated(currentCoin)
      ) {
        continue;
      }
      alreadyIncluded.push(key);
      dropDownData.push({
        value: `${currentCoin?.chain_name}_${currentCoin.symbol}`,
        options: {
          title: currentCoin.name,
          decimal: currentCoin.decimal,
          currencyRate: currentCoin.currencyRate,
          symbol: currentCoin.symbol,
          icon: currentCoin?.icon,
          walletAddress: getHederaLedgerAddress(currentCoin),
          type: currentCoin?.type,
          chain_name: currentCoin?.chain_name,
          chain_display_name:
            currentCoin.type === 'token' ||
            isBitcoinChain(currentCoin?.chain_name)
              ? currentCoin?.chain_display_name
              : '',
          displayTitle: `${currentCoin.symbol} (${currentCoin?.chain_display_name})`,
        },
        label: currentCoin.name,
      });
    }
    return dropDownData;
  },
);

export const selectCurrentCoin = state => {
  const currentWallet = selectCurrentWallet(state);
  const selectedCoinId = currentWallet?.selectedCoin;
  const selectedCoin = currentWallet?.coins?.find(
    item => item?._id === selectedCoinId,
  );
  if (!selectedCoin) {
    return null;
  }
  return selectedCoin;
};

export const selectAllWalletConnectSessions = createSelector(
  [state => state.wallets.allWallets],
  allWallets => {
    let sessionObj = {};
    allWallets.forEach(item => {
      const session = item.session || {};
      sessionObj = {...sessionObj, ...session};
    });
    return sessionObj;
  },
);

export const selectWalletConnectSessions = state => {
  const currentWallet = selectCurrentWallet(state);
  return currentWallet?.session || EMPTY_OBJECT;
};

export const selectWalletConnectData = createSelector(
  [state => state.wallets.allWallets],
  allWallets => {
    let walletObj = {};
    allWallets.forEach(item => {
      const walletData = item.walletData || {};
      walletObj = {...walletObj, ...walletData};
    });
    return walletObj;
  },
);

// The wallet a WalletConnect session belongs to (the one whose per-session
// data holds `sessionId`). A request is signed with that wallet's key,
// whichever wallet is open on screen.
const findWalletConnectOwner = (state, sessionId) =>
  sessionId
    ? (state?.wallets?.allWallets || []).find(
        wallet =>
          wallet?.walletData &&
          Object.prototype.hasOwnProperty.call(wallet.walletData, sessionId),
      )
    : undefined;

// That wallet's name, or null.
export const selectWalletConnectSignerName = sessionId => state =>
  findWalletConnectOwner(state, sessionId)?.walletName ?? null;

// That wallet's coins (same array, so a screen re-renders only when they
// change), or one shared empty list.
export const selectWalletConnectSignerCoins = sessionId => state =>
  findWalletConnectOwner(state, sessionId)?.coins || EMPTY_ARRAY;

export const selectIsBackedUp = state => {
  const currentWallet = selectCurrentWallet(state);
  return !!currentWallet?.isBackedup;
};

export const getCurrentWalletPhrase = state => {
  return selectCurrentWallet(state)?.phrase;
};

export const getCurrentWalletIsAddMoreAddressPopupHidden = state => {
  return selectCurrentWallet(state)?.isAddMoreAddressPopupHidden;
};

export const foundCoinInCurrentWallet = (currentWallet, page) => {
  const foundCoin = currentWallet?.coins?.find(item => item.page === page);
  return foundCoin || null;
};

export const getEthereumCoin = state => {
  const allCoins = selectUserCoins(state);
  return (
    allCoins?.find(
      item => item?.chain_name === 'ethereum' && item?.type === 'coin',
    ) || EMPTY_OBJECT
  );
};

export const getPendingTransactions = state => {
  return state?.wallets?.pendingTransactions || EMPTY_OBJECT;
};

export const getPendingTransactionsWithKey = (pendingTransactions, key) => {
  return Array.isArray(pendingTransactions[key])
    ? pendingTransactions[key]
    : [];
};

export const isAdding50MoreAddresses = state => {
  return selectCurrentWallet(state)?.isAdding50MoreAddresses;
};

export const getMasterClientId = state => {
  return state.wallets?.masterClientId;
};
export const getFailedTransaction = state => state.wallets?.failedTransaction;

export const selectCurrentCoinRecentTransaction = state =>
  selectCurrentCoin(state)?.recentTransaction;

// type: 'stake' | 'unstake' | 'withdraw' | 'regular' | 'all'
export const selectTransactionsByType = (type = 'all') =>
  createSelector(selectCurrentCoin, currentCoin => {
    const transactions = currentCoin?.transactions ?? [];
    if (type === 'all') return transactions;
    return transactions.filter(tx => tx?.transactionType === type);
  });

export const getLastCoinsScanTimestamp = state => {
  const currentWallet = selectCurrentWallet(state);
  return currentWallet?.lastCoinsScanTimestamp;
};

// One scan allowed per wallet within this window (also used by
// useCoinScanCooldown in the app for the countdown label).
export const COIN_SCAN_COOLDOWN_HOURS = 24;

export const isCoinScanAvailableForTimestamp = timestamp => {
  if (timestamp === null || timestamp === undefined) return true;
  return dayjs().diff(dayjs(timestamp), 'hour') >= COIN_SCAN_COOLDOWN_HOURS;
};

export const isCoinsScanTimestampValid = state =>
  isCoinScanAvailableForTimestamp(getLastCoinsScanTimestamp(state));

// One-time banner: only imported wallets that have never been scanned and
// never dismissed the banner (both flags persist on the wallet object).
export const selectShouldShowCoinSyncBanner = state => {
  const wallet = selectCurrentWallet(state);
  return (
    !!wallet?.isImported &&
    !wallet?.isCoinSyncBannerDismissed &&
    !wallet?.lastCoinsScanTimestamp
  );
};

// refreshAllWalletsCoins progress: whole run in flight, and the wallet whose
// coins are currently being fetched. In-flight UI state kept in this slice
// and reset on rehydrate by walletsPersistTransform (src/redux/store.js).
export const selectIsRefreshingAllWallets = state =>
  !!state.wallets?.isRefreshingAllWallets;

export const selectRefreshingWalletClientId = state =>
  state.wallets?.refreshingWalletClientId || null;

const sameAddress = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

// Hedera WalletConnect sessions carry the ledger account id (`0.0.N`) in the
// entry's `address` field (helper/walletConnectSession.getSessionAccountAddress),
// while the coin keeps it in `accountId`, separate from its EVM address.
const sameAccount = (entry, address) =>
  sameAddress(entry?.address, address) ||
  (typeof entry?.accountId === 'string' &&
    typeof address === 'string' &&
    entry.accountId.trim() === address.trim());

/**
 * Private key for `{chain_name, address}` from the live wallets in memory.
 * WalletConnect used to read it from the persisted per-session `walletData`,
 * which is now stripped of secrets at rest. Searches the current wallet
 * first, then every wallet; matches the coin itself, then its derive
 * addresses. Returns undefined when nothing matches.
 */
export const selectLivePrivateKey = (
  state,
  {chain_name, address, clientId},
) => {
  const allWallets = selectAllWallets(state) || [];
  const chain = chain_name?.toLowerCase?.();
  const preferred = clientId || state.wallets?.currentWalletClientId;
  const ordered = [
    ...allWallets.filter(w => w?.clientId === preferred),
    ...allWallets.filter(w => w?.clientId !== preferred),
  ];
  for (const wallet of ordered) {
    // A hidden wallet signs nothing, dApp requests included.
    if (wallet?.hideSettings?.isHidden) {
      continue;
    }
    for (const coin of wallet?.coins || []) {
      if (coin?.chain_name?.toLowerCase?.() !== chain) {
        continue;
      }
      if (sameAccount(coin, address) && coin.privateKey) {
        return coin.privateKey;
      }
      const derived = (coin.deriveAddresses || []).find(
        entry => sameAddress(entry?.address, address) && entry?.privateKey,
      );
      if (derived) {
        return derived.privateKey;
      }
    }
    const existing = wallet?.chain_existing_coin?.[chain];
    if (existing && sameAccount(existing, address) && existing.privateKey) {
      return existing.privateKey;
    }
  }
  return undefined;
};

// True for a listed account (BATCH_DELEGATION_NOTICE_ADDRESSES) that has not
// yet been seen with its batch delegation removed. No network call.
export const isBatchDelegationExposed = (state, address) => {
  const key = typeof address === 'string' ? address.toLowerCase() : '';
  return (
    !!key &&
    BATCH_DELEGATION_NOTICE_ADDRESSES.includes(key) &&
    !state?.wallets?.batchDelegationCleared?.[key]
  );
};
