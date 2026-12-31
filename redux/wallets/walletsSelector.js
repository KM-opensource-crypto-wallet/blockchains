import {
  getHederaLedgerAddress,
  isHederaUnactivated,
  generateUniqueKeyForChain,
  isBitcoinChain,
} from 'dok-wallet-blockchain-networks/helper';
import {
  buildSwapCoinOptions,
  getSwapCoinKey,
} from 'dok-wallet-blockchain-networks/helper/exchangeHelpers';
import {getTransferData} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {createSelector} from '@reduxjs/toolkit';
import dayjs from 'dayjs';
import {BATCH_DELEGATION_NOTICE_ADDRESSES} from 'dok-wallet-blockchain-networks/config/config';
import {findAccountPrivateKey} from 'dok-wallet-blockchain-networks/helper/coinKeyPair';
import {notSentError} from 'dok-wallet-blockchain-networks/helper/sendErrors';

// Stable fallbacks so selectors don't hand useSelector a fresh []/{} every
// call. Treat both as read-only - they are shared by every selector below.
const EMPTY_ARRAY = [];
const EMPTY_OBJECT = {};

export const selectAllWallets = state => {
  return state.wallets?.allWallets;
};

export const isWalletHiddenAndLocked = wallet =>
  !wallet?.walletName || !!wallet?.hideSettings?.isHidden;

// At least one wallet must stay that is not hidden with a code (a revealed one
// hides itself again), as the "Hide wallet" screens demand it, and that has its
// keys: with none, the next sign-in is refused.
const isPublicWallet = wallet =>
  !!wallet?.walletName &&
  !wallet?.hideSettings &&
  Boolean(
    wallet?.phrase ||
      wallet?.privateKey ||
      wallet?.coins?.some(coin => coin?.privateKey || coin?.extendedPrivateKey),
  );
export const isLastPublicWallet = (allWallets, clientId) => {
  const publicWallets = (allWallets || []).filter(isPublicWallet);
  return publicWallets.length === 1 && publicWallets[0].clientId === clientId;
};

// Memoized: these build new arrays, so without createSelector every call
// returns a fresh reference and useSelector re-renders on unrelated updates.
export const selectVisibleWallets = createSelector(
  [selectAllWallets],
  allWallets =>
    (allWallets || []).filter(wallet => !isWalletHiddenAndLocked(wallet)),
);

/**
 * False: the user has to create or import a wallet first. Asks for the hidden
 * mark only: a wallet saved without a name (possible in old versions) opens.
 */
export const hasVisibleWallet = state =>
  (selectAllWallets(state) || []).some(
    wallet => wallet && !wallet.hideSettings?.isHidden,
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

/** Of the open wallet: what a restore could not bring back (Home page). */
export const selectMissingAddresses = state => {
  const wallet = selectCurrentWallet(state);
  return wallet?.hideSettings?.isHidden ? undefined : wallet?.missingAddresses;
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
      // With what is staked, as in the row of the coin.
      const totalCourseNumber = Number(
        coin.totalBalanceCourse ?? coin.totalCourse,
      );
      totalAsset += Number.isNaN(totalCourseNumber) ? 0 : totalCourseNumber;
    }
  });
  return totalAsset.toFixed(2);
};

// The wallet a payment comes from: the one it names (a swap, a batch), else
// the one that holds the coin (a sale names no wallet; the open wallet goes
// first). Undefined when it was deleted. It can be a hidden one: see
// findPayingWallet.
const locatePayingWallet = (state, coin, namedWallet) => {
  const allWallets = selectAllWallets(state) || EMPTY_ARRAY;
  if (namedWallet) {
    return allWallets.find(wallet => wallet?.clientId === namedWallet.clientId);
  }
  const holdsCoin = wallet =>
    !!wallet?.coins?.some(
      item =>
        item?._id === coin?._id &&
        (item?.address === coin?.address ||
          // Another address of the coin was picked since.
          item?.deriveAddresses?.some(
            ({address}) => address === coin?.address,
          )),
    );
  const activeWallet = selectCurrentWallet(state);
  if (!coin?.address || holdsCoin(activeWallet)) {
    return activeWallet;
  }
  const holders = allWallets.filter(holdsCoin);
  return holders.find(wallet => !wallet.hideSettings?.isHidden) ?? holders[0];
};

// Says nothing about hiding: who reads it may not be meant to know.
export const PAYING_WALLET_MISSING_MESSAGE =
  'The wallet of this payment is not available. Nothing was sent. Please start the payment again.';

/**
 * The wallet a payment comes from. Refuses a hidden one: its keys are sealed,
 * and another wallet must never pay in its place.
 */
export const findPayingWallet = (state, coin, namedWallet) => {
  const wallet =
    locatePayingWallet(state, coin, namedWallet) ??
    namedWallet ??
    selectCurrentWallet(state);
  if (wallet?.hideSettings?.isHidden) {
    throw notSentError(PAYING_WALLET_MISSING_MESSAGE);
  }
  return wallet;
};

/** The same when it signs: a wallet that was deleted is refused too. */
export const requirePayingWallet = (state, coin, namedWallet) => {
  if (!locatePayingWallet(state, coin, namedWallet)) {
    throw notSentError(PAYING_WALLET_MISSING_MESSAGE);
  }
  return findPayingWallet(state, coin, namedWallet);
};

export const BATCH_ACCOUNT_MISSING_MESSAGE =
  'The account this batch is paid from is not in this wallet any more. Nothing was sent. Remove these payments and add them again.';

/**
 * {wallet, coin} that pays a batch. Its payments hold no key (nothing that is
 * saved does), so the key of their account is taken from its wallet. Without
 * it the wallet's first account would pay.
 */
export const findBatchPayer = (state, transaction) => {
  const {coinInfo, wallet_id} = transaction || {};
  const wallet = findPayingWallet(
    state,
    coinInfo,
    wallet_id ? {clientId: wallet_id} : null,
  );
  const privateKey = findAccountPrivateKey(wallet?.coins, coinInfo);
  if (!privateKey) {
    throw notSentError(BATCH_ACCOUNT_MISSING_MESSAGE);
  }
  return {wallet, coin: {...coinInfo, privateKey}};
};

/** Balance of the coin that pays the fees of `chainName`, in `wallet`. */
const nativeBalanceOf = (wallet, chainName, chainSymbol) =>
  wallet?.coins?.find(
    item =>
      item?.isInWallet &&
      item.symbol === chainSymbol &&
      item.chain_name === chainName &&
      item.type !== 'token',
  )?.totalAmount || 0;

/**
 * For the approval windows: the fee is paid by the wallet the payment names,
 * else by the open one.
 */
export const selectNativeBalance =
  ({chainName, chainSymbol, walletClientId}) =>
  state =>
    nativeBalanceOf(
      walletClientId
        ? (selectAllWallets(state) || EMPTY_ARRAY).find(
            wallet => wallet?.clientId === walletClientId,
          )
        : selectCurrentWallet(state),
      chainName,
      chainSymbol,
    );

export const getBalanceForNativeCoin = state => {
  const {currentCoin, feeBalance} = getTransferData(state) || {};
  if (feeBalance != null) {
    return feeBalance;
  }
  return currentCoin?.type === 'token'
    ? nativeBalanceOf(
        locatePayingWallet(state, currentCoin) ?? selectCurrentWallet(state),
        currentCoin?.chain_name,
        currentCoin?.chain_symbol,
      )
    : currentCoin?.totalAmount || 0;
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

// Visible wallets only: the list must not tell what a hidden wallet holds.
export const getCoinsOptions = createSelector(
  [selectVisibleWallets],
  buildSwapCoinOptions,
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
          contractAddress: currentCoin?.contractAddress,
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

// For the page that makes a payment link: each of two tokens with one symbol.
export const getPaymentLinkCoinsOptions = createSelector(
  [selectCurrentWallet],
  currentWallet => {
    const coins = (currentWallet?.coins ?? []).filter(
      coin => coin?.isInWallet && !isHederaUnactivated(coin),
    );
    return buildSwapCoinOptions([{coins}]).map(({value, options, label}) => {
      const coin = coins.find(item => getSwapCoinKey(item) === value);
      return {
        value,
        label,
        options: {
          ...options,
          type: coin.type,
          contractAddress: coin.contractAddress,
          walletAddress: getHederaLedgerAddress(coin),
          displayTitle: [
            `${coin.symbol} (${coin.chain_display_name})`,
            options.contract_label,
          ]
            .filter(Boolean)
            .join(' '),
        },
      };
    });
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

/** True when any wallet, not only the current one, has a connected site. */
export const hasWalletConnectSessions = state =>
  (state.wallets.allWallets || []).some(
    wallet => Object.keys(wallet?.session || {}).length > 0,
  );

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
// whichever wallet is open on screen. Installs from before one session per
// pairing can have two holders: the last one counts, as in the merged
// selectWalletConnectData, so the chain data, name, coins and key of a
// request all come from the same wallet.
export const findWalletConnectOwner = (state, sessionId) => {
  if (!sessionId) {
    return undefined;
  }
  const wallets = state?.wallets?.allWallets || [];
  for (let i = wallets.length - 1; i >= 0; i--) {
    const wallet = wallets[i];
    if (
      wallet?.walletData &&
      Object.prototype.hasOwnProperty.call(wallet.walletData, sessionId)
    ) {
      return wallet;
    }
  }
  return undefined;
};

// That wallet's chain data for the session (the stored array), or undefined.
export const selectWalletConnectSessionChains = sessionId => state =>
  findWalletConnectOwner(state, sessionId)?.walletData?.[sessionId];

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
