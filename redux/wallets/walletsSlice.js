import {
  getChain,
  getCoin,
  getHashString,
} from 'dok-wallet-blockchain-networks/cryptoChain';
import {
  createAsyncThunk,
  createSlice,
  current,
  original,
} from '@reduxjs/toolkit';
import {
  extractVaultPayload,
  hydrateWalletSecrets as hydrateAllWalletsSecrets,
  stripAllWalletsSecrets,
  stripWalletSecrets,
  toChainExistingEntry,
} from './walletSecrets';
import {captureError, logger} from 'services/logger';
import {
  clearSelectedUTXOs,
  setCurrentTransferData,
  setCurrentTransferSubmitting,
  setPendingTransferSubmitting,
  setUpdateTransactionSubmitting,
} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';
import {
  getPrice,
  NO_PRICES,
} from 'dok-wallet-blockchain-networks/service/coinMarketCap';
import {
  keepRateOfCurrency,
  withoutRate,
} from 'dok-wallet-blockchain-networks/helper/coinRate';
import {setLocalCurrency} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getLocalCurrency} from 'dok-wallet-blockchain-networks/redux/settings/settingsSelectors';
import {recordSentAddress} from 'dok-wallet-blockchain-networks/redux/sentAddressHistory/sentAddressHistorySlice';
import {
  countContractRepairs,
  isStaleBeforeRepair,
  repairWalletsContracts,
} from 'dok-wallet-blockchain-networks/helper/contractRepairs';
import {findForeignAddressRepairs} from 'dok-wallet-blockchain-networks/helper/foreignAddress';
import {stripCoinKeyMaterial} from 'dok-wallet-blockchain-networks/helper/catalogCoin';
import {
  fetchCoinByChainAPI,
  fetchCurrenciesAPI,
  registerUserAPI,
  reportExchangeTransactionHash,
} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  addExistingDeriveAddress,
  createCoin,
  createCoins,
  fetchBatchTransactionBalances,
  getCoinSnapshot,
  getNativeCoin,
  getSingleTransaction,
} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {
  canDeriveAddresses,
  findBatchPayer,
  requirePayingWallet,
  getMasterClientId,
  isLastPublicWallet,
  isWalletHiddenAndLocked,
  findWalletConnectOwner,
  selectAllCoinSymbol,
  selectAllWallets,
  selectCoinsForCurrentWallet,
  selectCurrentCoin,
  selectCurrentWallet,
  selectCurrentWalletClientId,
  selectIsRefreshingAllWallets,
  selectUserCoins,
  selectVisibleWallets,
  isBatchDelegationExposed,
  selectVisibleWalletNames,
  selectWalletConnectSignerCoins,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {selectListedCoins} from 'dok-wallet-blockchain-networks/redux/currency/currencySelectors';
import {isTickerTakenByListedCoin} from 'dok-wallet-blockchain-networks/helper/tokenTicker';
import {getSwapCoinKey} from 'dok-wallet-blockchain-networks/helper/exchangeHelpers';
import {
  createWalletIds,
  rebuildWalletFromSecret,
  joinCopies,
} from 'dok-wallet-blockchain-networks/helper/restoreRebuild';
import {
  getOwnPathsOfCoins,
  getOwnPathsOfVault,
  isSameAccount,
} from 'dok-wallet-blockchain-networks/helper/ownPaths';
import {
  hiddenRestoreOptions,
  rememberDeletedWalletId,
  restoreItemOfVaultEntry,
} from 'dok-wallet-blockchain-networks/security/vaultOnlyWallets';
import {
  closeWallet,
  entryHasKeys,
  hasTooManyWrongCodes,
  isWalletSealed,
  noteWrongCode,
  openWallet,
  sealWallet,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import {
  getLocallySignedEvmTransaction,
  getSignedPaymentAmount,
} from 'dok-wallet-blockchain-networks/helper/pendingPayment';
import {
  isMaybeSent,
  MAYBE_SENT_MESSAGE,
  MAYBE_SENT_TITLE,
  NETWORK_NOT_AVAILABLE_MESSAGE,
  notSentError,
  waitForSent,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {POLKADOT_RECEIVER_MESSAGE} from 'dok-wallet-blockchain-networks/helper/polkadotMinimum';
import {getTransferData} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {
  calculatePrice,
  checkValidChainForWalletImportWithPrivateKey,
  isEVMChain,
  generateUniqueKeyForChain,
  getNativeCoinByTokenCoin,
  isBitcoinChain,
  mergeUniqueAccounts,
  parseBalance,
  validateSupportedChain,
  isDeriveAddressSupportChain,
  isStakingChain,
  moveItem,
  validateNumber,
  isPendingTransactionSupportedChain,
  createPendingTransactionKey,
  getIndexFromDerivePath,
  getLargestNumber,
  getWalletTotalBalance,
  delay,
  getExplorerTxUrl,
  getStakignKey,
  isDexSwap,
  isPlausibleTxHash,
  isSwapBlockingError,
  SWAP_QUOTE_EXPIRED_ERROR,
  SOLANA_PREFLIGHT_REJECTED_PREFIX,
  HEDERA_USER_MESSAGES,
} from 'dok-wallet-blockchain-networks/helper';
import {derivePrivateKeyForPath} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';
import {
  getWalletConnectExecutor,
  resolveWalletConnectCoin,
  toWalletConnectError,
} from 'dok-wallet-blockchain-networks/helper/walletConnectCoin';
import {
  buildEvmWalletConnectTx,
  buildWalletSendCallsBatch,
  getEvmWalletConnectTxDigest,
  getWalletSendCallsDigest,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {getBitcoinAccount} from 'dok-wallet-blockchain-networks/helper/bitcoinAccount';
import {readXrplRequest} from 'dok-wallet-blockchain-networks/helper/xrplTxReview';
import {
  applyWalletConnectFeeOverrides,
  validateWalletConnectFeeOverrides,
} from 'dok-wallet-blockchain-networks/helper/walletConnectFeeOverrides';
import {
  findEditableApproval,
  isSameReviewedRequest,
  validateWalletConnectApprovalAmount,
  withApprovalAmount,
} from 'dok-wallet-blockchain-networks/helper/walletConnectApprovalEdit';
import {
  loadStaking,
  loadStakingBalance,
  getUnstakingNote,
} from 'dok-wallet-blockchain-networks/service/coinStaking';
import {selectWalletConnectCustomRpcUrl} from 'dok-wallet-blockchain-networks/helper/walletConnectSessionOwner';
import {checkWalletConnectApprovalToken} from 'dok-wallet-blockchain-networks/service/walletConnectApprovalToken';
import {
  EVM_MESSAGE_SIGN_METHODS,
  reviewEvmSignMessage,
} from 'dok-wallet-blockchain-networks/helper/evmSignReview';
import {
  getWalletConnectRequestOrigin,
  getWalletConnectVerifyStatus,
} from 'dok-wallet-blockchain-networks/helper/walletConnectVerify';
import {clearWalletConnectTransactionData} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';
import {
  BATCH_DELEGATION_NOTICE_ADDRESSES,
  EVM_SIGN_REQUEST_HANDLERS,
  NON_EVM_METHOD_HANDLERS,
  OLD_BATCH_CONTRACT_ADDRESS,
  isWalletConnectMethodForChain,
  WalletConnectMethods,
} from 'dok-wallet-blockchain-networks/config/config';
// import {ETH_WALLET_SEND_CALLS} from 'dok-wallet-blockchain-networks/service/walletConnect/etherWalletConnect';
import BigNumber from 'bignumber.js';
import {
  addCustomDeriveAddressToWallet,
  addDeriveAddresses,
  generateMnemonics,
} from 'myWallet/wallet.service';
import {APP_VERSION} from 'utils/common';
import {showToast} from 'utils/toast';
import {MainNavigation} from 'utils/navigation';
import {normalizeSecretCode, verifySecretCode} from 'utils/hideWallet';
import {v4} from 'uuid';
import {
  setIsAddingGroup,
  setIsRemovingGroup,
} from 'dok-wallet-blockchain-networks/redux/currency/currencySlice';
import {getIsMaxWalletLimitReached} from 'dok-wallet-blockchain-networks/redux/cryptoProviders/cryptoProvidersSelectors';
import {clearTransactionsForSelectedChain} from 'dok-wallet-blockchain-networks/redux/batchTransaction/batchTransactionSlice';
import {selectCustomRpcUrlByChainAndWallet} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSelectors';
import {getChangedOrderProblem} from 'dok-wallet-blockchain-networks/helper/orderFunds';

const ETH_WALLET_SEND_CALLS = 'wallet_sendCalls';

// An account made for one EVM chain is one of all of them.
const isCoinOfAccountChain = (coin, chain_name) =>
  chain_name === coin?.chain_name ||
  (isEVMChain(chain_name) && isEVMChain(coin?.chain_name));

const hasAccount = (coin, account) =>
  coin?.address === account?.address ||
  !!coin?.deriveAddresses?.some(
    item =>
      item?.address === account?.address ||
      item?.derivePath === account?.derivePath,
  );

const addAccount = (coin, chain_name, account) => {
  if (!isCoinOfAccountChain(coin, chain_name)) {
    return coin;
  }
  const deriveAddresses = Array.isArray(coin?.deriveAddresses)
    ? [...coin.deriveAddresses]
    : [];
  if (!deriveAddresses.length) {
    deriveAddresses.push({
      address: coin?.address,
      privateKey: coin?.privateKey,
    });
  }
  if (!hasAccount({deriveAddresses}, account)) {
    deriveAddresses.push({...account, isCustom: true});
  }
  return {...coin, deriveAddresses};
};

// Adds the addresses with a path of the user's own (helper/ownPaths) to the
// coins of a wallet that is made again. `missing`: those that gave another
// address or key, or whose coin the wallet does not have, and the extra
// addresses, which the user switches on again.
const addOwnAddresses = async (coins, phrase, ownPaths) => {
  let result = coins;
  const missing = [];
  for (const saved of ownPaths) {
    if (saved.isExtra) {
      missing.push(saved);
      continue;
    }
    const {chain_name, derivePath} = saved;
    let account = null;
    try {
      const answer = await addCustomDeriveAddressToWallet(
        chain_name,
        phrase,
        derivePath,
      );
      account = answer?.account;
    } catch (error) {
      console.warn('own path not derived', error?.message);
    }
    if (
      isSameAccount(saved, account) &&
      result.some(coin => isCoinOfAccountChain(coin, chain_name))
    ) {
      result = result.map(coin =>
        hasAccount(coin, account)
          ? coin
          : addAccount(coin, chain_name, account),
      );
    } else {
      missing.push({chain_name, derivePath});
    }
  }
  return {coins: result, missing};
};

const getUniqueAccounts = (oldAccounts, newAccounts) => {
  if (!Array.isArray(oldAccounts) && Array.isArray(newAccounts)) {
    return newAccounts;
  } else if (Array.isArray(oldAccounts) && Array.isArray(newAccounts)) {
    let newUniqueAccount = [];
    for (let i = 0; i < newAccounts.length; i++) {
      const tempNewAccount = newAccounts[i];
      const foundAccount = oldAccounts.find(
        item =>
          item.address === tempNewAccount.address ||
          item.derivePath === tempNewAccount.derivePath,
      );
      if (!foundAccount) {
        newUniqueAccount.push(tempNewAccount);
      }
    }
    return [...oldAccounts, ...newUniqueAccount];
  }
};

const extractChainExistingCoins = (chain_existing_coin, coins) => {
  if (!Array.isArray(coins)) {
    return null;
  }
  // A copy: callers pass payload objects as well as drafts.
  const chainWallets = {...(chain_existing_coin || {})};
  coins.forEach(item => {
    if (item?.chain_name && (item?.address || item?.privateKey)) {
      if (!chainWallets[item.chain_name]) {
        chainWallets[item.chain_name] = {
          address: item?.address,
          accountId: item?.accountId,
          privateKey: item?.privateKey,
          publicKey: item?.publicKey,
          extendedPublicKey: item?.extendedPublicKey,
          extendedPrivateKey: item?.extendedPrivateKey,
        };
      } else {
        // Coin syncs before this fix stored the whole coin here (every derive
        // key included); normalize it the next time the wallet is touched.
        chainWallets[item.chain_name] = toChainExistingEntry(
          chainWallets[item.chain_name],
        );
      }
    }
  });
  return chainWallets;
};

const CATALOG_FIELDS = [
  'name',
  'icon',
  'order',
  'chainId',
  'chain_symbol',
  'chain_display_name',
  'token_type',
];

const pickCatalogFields = source => {
  const fields = {};
  CATALOG_FIELDS.forEach(field => {
    if (source[field] !== undefined) {
      fields[field] = source[field];
    }
  });
  return fields;
};

// A refresh snapshot copies the coin as it was when the refresh started; a
// catalog sync that landed since then owns these fields.
const keepCatalogFields = (snapshot, stored) =>
  stored ? {...snapshot, ...pickCatalogFields(stored)} : snapshot;

const byCoinId = coins => new Map((coins || []).map(coin => [coin?._id, coin]));

// What the user, or the coin's own page, can change while a refresh of all
// coins runs. That refresh asks for none of them, so a change is newer.
const CHANGED_MEANWHILE_FIELDS = [
  'isInWallet',
  'deriveAddresses',
  'transactions',
  'recentTransaction',
  'staking',
  'stakingInfo',
  'UTXOs',
  'listOfUnClaimedDeposits',
  'isDelegationAvailable',
  'privateKey',
  'extendedPrivateKey',
];
// What one read of the balance gives.
const BALANCE_FIELDS = [
  'totalAmount',
  'totalCourse',
  'totalBalance',
  'totalBalanceCourse',
  'stakingBalance',
  'unstakingBalance',
  'stakingCourse',
  'energyBalance',
  'bandwidthBalance',
  'minimumBalance',
  'isBalanceUnread',
];
// `asked`: the lists a refresh of one coin did ask for; its answer counts.
const pickChangedMeanwhile = (started, stored, refreshed, asked = []) => {
  const fields = {};
  if (!started) {
    return fields;
  }
  // Without an answer a refresh has only the amounts from when it started.
  if (
    refreshed.isBalanceUnread &&
    (started.totalAmount !== stored.totalAmount ||
      started.totalBalance !== stored.totalBalance)
  ) {
    BALANCE_FIELDS.forEach(field => {
      fields[field] = stored[field];
    });
  }
  CHANGED_MEANWHILE_FIELDS.forEach(field => {
    if (started[field] !== stored[field] && !asked.includes(field)) {
      fields[field] = stored[field];
    }
  });
  // "The old addresses were searched" goes with the list that has them.
  if ('deriveAddresses' in fields) {
    fields.isLegacyScanDone = stored.isLegacyScanDone;
  }
  // "The history could not be read" goes with the history.
  if (
    'transactions' in fields ||
    (!asked.includes('transactions') &&
      !!started.isHistoryUnread !== !!stored.isHistoryUnread)
  ) {
    fields.isHistoryUnread = stored.isHistoryUnread;
  }
  return fields;
};

// For a coin that moved to another address: what it shows belongs to the old
// one, until the next refresh.
const NOTHING_LOADED = {
  minimumBalance: '0',
  totalAmount: '0',
  totalCourse: '0',
  totalBalance: '0',
  totalBalanceCourse: '0',
  stakingBalance: '0',
  unstakingBalance: '0',
  stakingCourse: '0',
  energyBalance: '0',
  bandwidthBalance: '0',
  isBalanceUnread: false,
  isHistoryUnread: false,
  isDelegationAvailable: false,
  transactions: [],
  staking: [],
  stakingInfo: [],
};

// The first address of a coin with its key; null when the key is not there.
// Address and key must move together: before unlock the derive entries carry no
// keys (stripped at rest), and the vault would later fill in the key of the
// address used last. A Bitcoin address of a list made again from the account's
// public key has no key of its own: it is worked out, as in
// setSelectedDeriveAddress.
const getDefaultAddress = coin => {
  const first = coin?.deriveAddresses?.[0];
  const privateKey =
    first?.privateKey ||
    derivePrivateKeyForPath({
      chain_name: coin?.chain_name,
      extendedPrivateKey: coin?.extendedPrivateKey,
      derivePath: first?.derivePath,
    });
  if (!first?.address || !privateKey) {
    return null;
  }
  return {
    address: first.address,
    privateKey,
    ...(first.address !== coin.address && NOTHING_LOADED),
  };
};

const refreshCoinsFromCatalog = (coins, catalog) => {
  if (!Array.isArray(catalog) || !catalog.length) {
    return coins;
  }
  const latestByKey = new Map(
    catalog.map(item => [generateUniqueKeyForChain(item), item]),
  );
  return coins.map(coin => {
    const latest = latestByKey.get(generateUniqueKeyForChain(coin));
    return latest ? {...coin, ...pickCatalogFields(latest)} : coin;
  });
};

export const RELOCK_OPTIONS = {
  RELAUNCH: 'RELAUNCH',
  BACKGROUND: 'BACKGROUND',
  MANUAL: 'MANUAL',
};

const findWalletByClientId = (state, clientId) =>
  state.allWallets.find(wallet => wallet?.clientId === clientId);

// Mutating callers rely on always getting an object back. Use
// findWalletByClientId when you need to know whether the wallet exists —
// the {} fallback here is truthy and will defeat an existence check.
const getWalletByClientId = (state, clientId) =>
  findWalletByClientId(state, clientId) || {};

const getCurrentWallet = state =>
  getWalletByClientId(state, state.currentWalletClientId);

// The wallet a site was approved with; null when it is gone by now.
const findApprovingWallet = (state, clientId) =>
  clientId ? findWalletByClientId(state, clientId) : getCurrentWallet(state);

// The wallet an answer belongs to: the one it was asked for, also when another
// one is open by now. Null when it is gone, hidden or locked since: the answer
// still carries its keys, which must not come back into memory.
const findAnsweredWallet = (state, clientId) => {
  if (state.areKeysCleared) {
    return null;
  }
  const wallet = findWalletByClientId(
    state,
    clientId ?? state.currentWalletClientId,
  );
  return wallet && !wallet.hideSettings?.isHidden ? wallet : null;
};

// Anyone can make a token with the ticker of another one, so a token is the
// same only with the same contract.
const isSameCoin = (first, second) =>
  (!!first?._id && first._id === second?._id) ||
  (!!first?.chain_name && getSwapCoinKey(first) === getSwapCoinKey(second));

// Adds coins to a wallet. A coin that is there already (added twice at once, or
// switched off) is only switched on.
const addCoinsTo = (wallet, newCoins) => {
  const coins = Array.isArray(wallet.coins) ? [...wallet.coins] : [];
  newCoins.forEach(newCoin => {
    const index = coins.findIndex(coin => isSameCoin(coin, newCoin));
    if (index === -1) {
      coins.push(newCoin);
    } else if (!coins[index].isInWallet) {
      coins[index] = {...coins[index], isInWallet: true};
    }
  });
  wallet.coins = coins;
  wallet.chain_existing_coin = extractChainExistingCoins(
    wallet.chain_existing_coin,
    coins,
  );
};

const reassignCurrentWalletIfHiddenState = state => {
  const currentWallet = getCurrentWallet(state);
  if (!isWalletHiddenAndLocked(currentWallet)) {
    return;
  }
  const firstVisibleWallet = state.allWallets.find(
    item => !isWalletHiddenAndLocked(item),
  );
  if (firstVisibleWallet) {
    state.currentWalletClientId = firstVisibleWallet.clientId;
  }
};

// After a payment. `walletClientId`: the wallet that paid. It need not be the
// open one, and the same coin has the same _id in every wallet.
const refreshCoinData = (
  {dispatch, getState},
  currentCoin,
  txHash = null,
  walletClientId = undefined,
) => {
  const routeName = MainNavigation.getCurrentRouteName();
  if (routeName === 'TransactionList' || routeName === '/home/transactions') {
    dispatch(
      refreshCurrentCoin({
        currentCoin,
        walletClientId,
        fetchTransaction: true,
      }),
    );
  } else if (routeName === 'TransactionDetails') {
    dispatch(refreshCurrentCoin({currentCoin, walletClientId, txHash}));
  } else {
    dispatch(refreshCoins({walletClientId}));
    // A swap can pay out to the open wallet.
    if (
      walletClientId &&
      walletClientId !== selectCurrentWalletClientId(getState())
    ) {
      dispatch(refreshCoins());
    }
  }
};

// Web takes the keys out of memory when it locks. What would put keys there
// after that is refused; it can be done again. Only a restore from the vault
// runs while it is locked (`isVaultRestore`).
const LOCKED_MEANWHILE_MESSAGE =
  'The wallet was locked. Sign in and try again.';
const isLocked = getState => getState().wallets.areKeysCleared;

export const createWallet = createAsyncThunk(
  'wallets/createWallet',
  async (walletData, thunkAPI) => {
    //const {walletName, phrase} = walletData;
    const currentState = thunkAPI.getState();
    const visibleWalletNames = selectVisibleWalletNames(currentState);
    const allWallets = selectAllWallets(currentState);
    const currentWallet = selectCurrentWallet(currentState);
    const isMaxWalletLimitReached = getIsMaxWalletLimitReached(currentState);
    if (isMaxWalletLimitReached) {
      const message =
        'You have reached the maximum wallet limit, For more details ask contact support';
      console.warn(message);
      showToast({
        type: 'errorToast',
        title: 'Wallet limit reached',
        message,
      });
      return thunkAPI.rejectWithValue(message);
    }

    const newStoreWallet = {
      walletName: walletData.walletName ?? currentWallet.walletName,
      // restoreClientId: a wallet rebuilt from its vault entry keeps its id.
      clientId: walletData.restoreClientId || v4(),
    };
    let isFromImportWallet = !!walletData.phrase || !!walletData?.privateKey;
    let isImportWalletWithPrivateKey = !!walletData?.privateKey;
    // A mnemonic generated in-app (below) can never have been used with the
    // old nonstandard bitcoin derivation scheme, so its coins skip the legacy
    // window entirely. Imported phrases/keys must be scanned instead.
    walletData.isLegacyFree = !isFromImportWallet;
    newStoreWallet.isLegacyFree = !isFromImportWallet;
    let privateKey = null;
    let address = null;
    let chain_name = null;
    if (!walletData.phrase && !walletData?.privateKey) {
      const nativeWallet = await generateMnemonics();
      walletData.phrase = nativeWallet.mnemonic.phrase;
    }
    let coins;
    try {
      // coins = await createCoins(walletData.phrase);
      if (walletData?.privateKey && walletData?.chain_name) {
        const newCoin = await fetchCoinByChainAPI({
          chain_name: walletData?.chain_name,
        });
        if (!newCoin) {
          console.error('coin not found');
          return thunkAPI.rejectWithValue(
            'The data of this network could not be loaded. Check your connection and try again.',
          );
        }
        const createdCoin = await createCoin(
          walletData,
          {...newCoin, isInWallet: true},
          currentState,
        );
        if (createdCoin?.address && createdCoin?.privateKey) {
          address = createdCoin?.address;
          privateKey = createdCoin?.privateKey;
          chain_name = walletData?.chain_name;
          coins = [createdCoin];
        } else {
          console.error('coin not created');
          return thunkAPI.rejectWithValue(
            'This key gives no address on this network. Check the key and the network and try again.',
          );
        }
      } else {
        // Check if selectedCoins is provided (from SelectCoins screen)

        if (
          walletData?.selectedCoins &&
          Array.isArray(walletData.selectedCoins) &&
          walletData.selectedCoins.length > 0
        ) {
          coins = await createCoins(
            walletData,
            currentState,
            true,
            walletData.selectedCoins,
          );
        } else {
          coins = await createCoins(walletData, currentState, true);
        }
      }
    } catch (error) {
      // Only counts and flags here: walletData carries the phrase/private key.
      captureError(error, {
        tags: {
          area: 'wallet',
          op: isFromImportWallet ? 'import' : 'create',
          with_private_key: String(isImportWalletWithPrivateKey),
        },
        extra: {selectedCoinsCount: walletData?.selectedCoins?.length ?? null},
      });
      return thunkAPI.rejectWithValue(error);
      // throw error;
    }
    // `deriveKeys`: from the vault entry of a wallet that is rebuilt.
    const ownAddresses = await addOwnAddresses(
      coins,
      walletData.phrase,
      getOwnPathsOfVault(walletData.phrase && walletData.deriveKeys),
    );
    coins = ownAddresses.coins;
    newStoreWallet.coins = coins;
    // If selectedCoins were provided, mark all of them as isInWallet
    // Otherwise, only mark coins with status: true
    if (
      walletData?.selectedCoins &&
      Array.isArray(walletData.selectedCoins) &&
      walletData.selectedCoins.length > 0
    ) {
      coins.forEach(item => (item.isInWallet = true));
    } else {
      coins
        .filter(item => item?.status)
        .forEach(item => (item.isInWallet = true));
    }
    if (walletData?.phrase) {
      newStoreWallet.phrase = walletData.phrase;
    }
    // A hidden wallet rebuilt from its vault entry keeps its code. Revealed
    // with that code (revealHiddenWallet) it is on screen now; found again at
    // sign-in or by a restore it stays hidden.
    if (walletData?.hideSettings) {
      newStoreWallet.hideSettings = {
        relockOption: RELOCK_OPTIONS.RELAUNCH,
        ...walletData.hideSettings,
        isHidden: Boolean(walletData.staysHidden),
      };
    }
    // The Home page names them while this wallet is open, until the user has
    // closed the list.
    if (ownAddresses.missing.length) {
      newStoreWallet.missingAddresses = ownAddresses.missing;
    }
    if (!walletData.replace) {
      if (allWallets.length === 0 && !newStoreWallet.walletName) {
        newStoreWallet.walletName = 'Main Wallet';
      } else if (
        visibleWalletNames.includes(newStoreWallet.walletName) ||
        !newStoreWallet.walletName
      ) {
        // Counted and compared with the visible wallets only, so a default
        // name never gives away how many wallets are hidden.
        let newWalletName;
        if (allWallets.length) {
          let newWalletIndex = visibleWalletNames.length + 1;
          do {
            newWalletName = `Wallet ${newWalletIndex}`;
            newWalletIndex += 1;
          } while (visibleWalletNames.includes(newWalletName) === true);
        }
        newStoreWallet.walletName = newWalletName;
      }
      newStoreWallet.id = `${allWallets.length + 1}`;
    }
    if (isLocked(thunkAPI.getState) && !walletData.isVaultRestore) {
      return thunkAPI.rejectWithValue(LOCKED_MEANWHILE_MESSAGE);
    }
    walletData.newStoreWallet = newStoreWallet;
    const masterClientId = getMasterClientId(currentState);
    logger.info('wallet.created', {
      op: isFromImportWallet ? 'import' : 'create',
      with_private_key: isImportWalletWithPrivateKey,
      coins: Array.isArray(coins) ? coins.length : 0,
      total_wallets: allWallets.length + 1,
    });
    registerUserAPI({
      coins: walletData.newStoreWallet?.coins,
      clientId: newStoreWallet?.clientId,
      masterClientId,
      is_create_wallet: true,
      is_imported: isFromImportWallet,
    });
    if (isFromImportWallet) {
      setTimeout(() => {
        thunkAPI.dispatch(refreshCoins());
      }, 1000);
    }
    return {
      newStoreWallet: newStoreWallet,
      replace: walletData.replace,
      keepCurrentWallet: Boolean(walletData.keepCurrentWallet),
      isFromImportWallet,
      isImportWalletWithPrivateKey,
      // Its phrase came from the vault: nobody typed it in.
      isRebuilt: Boolean(
        walletData.restoreClientId || walletData.isVaultRestore,
      ),
      address,
      privateKey,
      chain_name,
    };
  },
);

/**
 * Rebuilds wallets the vault holds but the wallet list lost (a failed save),
 * from their own phrase or private key, under their original id and without
 * switching the current wallet. `entries`: {clientId: vault entry}, from
 * security/vaultOnlyWallets. Resolves {rebuilt, failed}; never rejects.
 */
export const recoverVaultOnlyWallets = createAsyncThunk(
  'wallets/recoverVaultOnlyWallets',
  async ({entries} = {}, thunkAPI) => {
    let rebuilt = 0;
    let failed = 0;
    for (const [clientId, entry] of Object.entries(entries || {})) {
      // The rest is found again at the next sign-in.
      if (isLocked(thunkAPI.getState)) {
        break;
      }
      const item = restoreItemOfVaultEntry(entry);
      if (!item) {
        failed += 1;
        continue;
      }
      try {
        const hiddenOptions = hiddenRestoreOptions(clientId, entry);
        await thunkAPI
          .dispatch(
            createWallet({
              ...item,
              ...hiddenOptions,
              walletName: 'Recovered wallet',
              restoreClientId: clientId,
              keepCurrentWallet: true,
            }),
          )
          .unwrap();
        rebuilt += 1;
      } catch (error) {
        if (isLocked(thunkAPI.getState)) {
          break;
        }
        failed += 1;
        captureError(error, {tags: {area: 'vault', op: 'recover_wallet'}});
      }
    }
    logger.info('vault.wallets_recovered', {rebuilt, failed});
    return {rebuilt, failed};
  },
);

/**
 * Hides a wallet with a new code: its current keys are sealed under a new
 * wallet key wrapped with the code, then the hide settings are saved. The
 * vault sync then keeps only the sealed copy and takes the keys out of
 * memory (security/vaultSync). `settings`: setWalletHideSettings' payload.
 */
export const hideWalletWithCode = createAsyncThunk(
  'wallets/hideWalletWithCode',
  async ({clientId, code, settings}, {dispatch, getState}) => {
    const wallet = selectAllWallets(getState())?.find(
      item => item?.clientId === clientId,
    );
    const entry = extractVaultPayload(wallet ? [wallet] : []).wallets[clientId];
    // A wallet that hid itself meanwhile (relock on background) keeps its
    // code: the new settings would be refused, so its sealed copy must not
    // change either, or neither code would open it.
    const stillOnScreen = () =>
      !selectAllWallets(getState())?.find(item => item?.clientId === clientId)
        ?.hideSettings?.isHidden;
    if (entry && entryHasKeys(entry)) {
      // The same form of the code the check values are made from.
      const sealedNow = await sealWallet(
        clientId,
        entry,
        normalizeSecretCode(code),
        {canCommit: stillOnScreen},
      );
      if (!sealedNow) {
        throw new Error('The wallet was hidden before the code was saved');
      }
    } else if (!stillOnScreen()) {
      throw new Error('The wallet was hidden before the code was saved');
    }
    dispatch(setWalletHideSettings({clientId, ...settings}));
  },
);

/**
 * Reveals a hidden wallet with its code. A sealed wallet's keys are opened
 * and put back into memory; a wallet hidden before sealing existed is sealed
 * now, so hiding it again takes its keys out of memory.
 */
export const revealHiddenWallet = createAsyncThunk(
  'wallets/revealHiddenWallet',
  async ({clientId, code: typedCode}, {dispatch, getState}) => {
    // The same form of the code the check values are made from.
    const code = normalizeSecretCode(typedCode);
    const listed = selectAllWallets(getState())?.find(
      item => item?.clientId === clientId,
    );
    // Checking the code takes about a second.
    const refuseIfLocked = () => {
      if (isLocked(getState)) {
        closeWallet(clientId);
        throw new Error(LOCKED_MEANWHILE_MESSAGE);
      }
    };
    if (isWalletSealed(clientId) && listed?.isHiddenPlaceholder) {
      // Restored from the vault without its wallet data: rebuilt from its
      // own phrase or key, under its id. It stays a hidden wallet, revealed
      // now: same code, sealed copy kept, its key open. The placeholder is
      // replaced only once the rebuilt wallet exists (createWallet), so a
      // failed rebuild leaves it as it was.
      const entry = await openWallet(clientId, code);
      refuseIfLocked();
      const item = restoreItemOfVaultEntry(entry);
      if (!item) {
        closeWallet(clientId);
        throw new Error('The hidden wallet has no phrase or key to restore');
      }
      try {
        await dispatch(
          createWallet({
            ...item,
            walletName: 'Restored wallet',
            restoreClientId: clientId,
            hideSettings: listed.hideSettings,
          }),
        ).unwrap();
      } catch (error) {
        closeWallet(clientId);
        throw error;
      }
      return;
    }
    if (isWalletSealed(clientId)) {
      const entry = await openWallet(clientId, code);
      refuseIfLocked();
      dispatch(hydrateWalletSecrets({v: 1, wallets: {[clientId]: entry}}));
      dispatch(resetCoinsToDefaultAddressForPrivacyMode({clientId}));
    } else {
      const wallet = selectAllWallets(getState())?.find(
        item => item?.clientId === clientId,
      );
      // Not sealed yet (hidden before sealing existed): only its own code's
      // check values say the code is right.
      const settings = wallet?.hideSettings;
      const matches =
        !!settings &&
        (await verifySecretCode(
          code,
          settings.secretCodeSalt,
          settings.secretCodeIterations,
          settings.secretCodeHash,
        ));
      if (!matches) {
        throw new Error('This code does not open this wallet');
      }
      const entry = extractVaultPayload(wallet ? [wallet] : []).wallets[
        clientId
      ];
      if (entry && entryHasKeys(entry)) {
        await sealWallet(clientId, entry, code);
      }
      refuseIfLocked();
    }
    dispatch(setWalletRevealed({clientId, isHidden: false}));
  },
);

export const createWalletsBatch = createAsyncThunk(
  'wallets/createWalletsBatch',
  async (walletsDataArray, thunkAPI) => {
    if (!Array.isArray(walletsDataArray) || walletsDataArray.length === 0) {
      return thunkAPI.rejectWithValue('Invalid or empty wallets data array');
    }
    const currentState = thunkAPI.getState();
    const visibleWalletNames = selectVisibleWalletNames(currentState);
    const isMaxWalletLimitReached = getIsMaxWalletLimitReached(currentState);

    if (isMaxWalletLimitReached) {
      const message = 'Max wallet limit reached.';
      showToast({type: 'errorToast', title: message});
      return thunkAPI.rejectWithValue(message);
    }

    // Wallets from a backup without a backup password: every address and
    // key is worked out again from the wallet's own phrase or private key
    // (helper/restoreRebuild). Backups with a password are taken as they
    // are: nobody can change them without that password.
    const prepared = [];
    const failedWallets = [];
    let skippedCoins = 0;
    const listedCoins = selectListedCoins(currentState);
    for (const entry of joinCopies(walletsDataArray)) {
      const {fromLegacyBackup, ...walletData} = entry || {};
      if (!fromLegacyBackup) {
        prepared.push(walletData);
        continue;
      }
      const result = await rebuildWalletFromSecret(
        walletData,
        (phrase, coin, data) => getCoin(phrase, coin, null, data),
        listedCoins,
      );
      if (!result.wallet) {
        failedWallets.push({clientId: walletData.clientId});
        continue;
      }
      skippedCoins += result.skippedCoins;
      const ownAddresses = await addOwnAddresses(
        result.wallet.coins,
        result.wallet.phrase,
        result.wallet.phrase ? getOwnPathsOfCoins(walletData.coins) : [],
      );
      prepared.push({
        ...result.wallet,
        coins: ownAddresses.coins,
        ...(ownAddresses.missing.length && {
          missingAddresses: ownAddresses.missing,
        }),
      });
    }

    // Visible names only: a restored wallet's name never shows that a hidden
    // wallet has it.
    const reservedNames = new Set([...visibleWalletNames]);

    const walletIdOf = createWalletIds(v4);
    const newWallets = prepared.map(walletData => {
      let newWalletName = walletData.walletName;

      if (!newWalletName || reservedNames.has(newWalletName)) {
        do {
          newWalletName = `Backup ${newWalletName}`;
        } while (reservedNames.has(newWalletName));
      }

      reservedNames.add(newWalletName);

      return {
        ...walletData,
        walletName: newWalletName,
        clientId: walletIdOf(walletData.clientId),
        updateTimestamp: Date.now(),
        coinsSortOption: walletData.coinsSortOption || 'default',
        // Its rates can be of another currency than this app's.
        ...(Array.isArray(walletData.coins) && {
          coins: walletData.coins.map(withoutRate),
        }),
      };
    });

    if (isLocked(thunkAPI.getState)) {
      throw new Error(LOCKED_MEANWHILE_MESSAGE);
    }
    return {
      newWallets,
      failedWallets,
      skippedCoins,
      hasMissingAddresses: newWallets.some(wallet => wallet.missingAddresses),
    };
  },
);

export const addToken = createAsyncThunk(
  'wallets/addToken',
  async (tokenData, thunkAPI) => {
    //const {walletName, phrase} = walletData;
    const validatedChainName = validateSupportedChain(tokenData?.chain_name);
    if (!validatedChainName) {
      console.error('chain not supported');
      return null;
    }
    const currentState = thunkAPI.getState();
    const allCoinSymbol = selectAllCoinSymbol(currentState);
    if (allCoinSymbol.includes(generateUniqueKeyForChain(tokenData))) {
      console.error(`${tokenData?.symbol} already added`);
      showToast({
        type: 'errorToast',
        title: 'Duplication',
        message: `${tokenData?.symbol} already added`,
      });

      return null;
    }

    const currentWallet = selectCurrentWallet(currentState);
    const wallet = selectCurrentWallet(currentState);
    const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
      tokenData?.chain_name,
      wallet?.clientId,
    )(currentState);
    const nativeCoin = await getCoin(
      currentWallet.phrase,
      tokenData,
      null,
      currentWallet,
      customRpcUrl,
    );
    const isBitcoin = isBitcoinChain(tokenData?.chain_name);
    const stakingKey = getStakignKey(tokenData?.chain_name, tokenData?.symbol);
    const isStaking = isStakingChain(stakingKey);
    const symbol = tokenData.symbol;
    const localCurrency = currentState.settings.localCurrency || 'USD';
    const priceObj = await getPrice(symbol, localCurrency);
    // A token that reuses the ticker of a listed coin of its network is not
    // that coin: it gets no price from the ticker and is marked unverified.
    const isUnverifiedTicker = isTickerTakenByListedCoin(
      tokenData,
      selectListedCoins(currentState),
    );
    const currentPrice = isUnverifiedTicker
      ? 0
      : priceObj[tokenData.symbol] || 0;

    let balance = 0;
    let deriveAddresses = [];
    let stakingInfo = [];

    // It takes long time
    const {
      stakingBalance,
      unstakingBalance,
      energyBalance,
      bandwidthBalance,
      isUnread: isStakingUnread,
    } = await loadStakingBalance({nativeCoin, coin: tokenData});
    if (isStaking && tokenData?.type === 'coin') {
      ({stakingInfo} = await loadStaking({
        nativeCoin,
        coin: tokenData,
        price: currentPrice,
        stakingBalance: parseBalance(stakingBalance, tokenData?.decimal),
      }));
    }

    let legacyScanDone = false;
    let isBalanceUnread = isStakingUnread;
    try {
      const resp = (await nativeCoin.getBalance?.()) || 0;
      if (isBitcoin) {
        balance = resp?.totalBalance || 0;
        if (Array.isArray(resp?.deriveAddresses)) {
          deriveAddresses = resp?.deriveAddresses;
        }
        legacyScanDone = !!resp?.isLegacyScanDone;
      } else {
        balance = resp;
      }
    } catch (e) {
      // The coin is added all the same; the next refresh asks again.
      isBalanceUnread = true;
      if (isBitcoin && Array.isArray(nativeCoin.deriveAddresses)) {
        deriveAddresses = nativeCoin.deriveAddresses;
      }
    }

    const totalBalanceString = new BigNumber(stakingBalance)
      .plus(new BigNumber(unstakingBalance))
      .plus(new BigNumber(balance))
      .toString();
    let coinObj = {
      ...tokenData,
      isInWallet: true,
      address: nativeCoin.address,
      accountId: nativeCoin.accountId,
      privateKey: nativeCoin.privateKey,
      publicKey: nativeCoin.publicKey,
      phrase: nativeCoin.phrase,
      totalCourse: calculatePrice(balance, tokenData?.decimal, currentPrice),
      currencyRate: currentPrice,
      isUnverifiedTicker,
      isPriceUnread:
        priceObj === NO_PRICES && !isUnverifiedTicker && !currentPrice,
      isBalanceUnread,
      totalAmount: parseBalance(balance, tokenData?.decimal),
      appVersion: APP_VERSION,
      transactions: [],
      stakingCourse: calculatePrice(
        stakingBalance,
        tokenData?.decimal,
        currentPrice,
      ),
      stakingBalance: parseBalance(stakingBalance, tokenData?.decimal),
      unstakingBalance: parseBalance(unstakingBalance, tokenData?.decimal),
      totalBalanceCourse: calculatePrice(
        totalBalanceString,
        tokenData?.decimal,
        currentPrice,
      ),
      totalBalance: parseBalance(totalBalanceString, tokenData?.decimal),
      stakingInfo,
      energyBalance: parseBalance(energyBalance, tokenData?.decimal),
      bandwidthBalance: parseBalance(bandwidthBalance, tokenData?.decimal),
    };
    if (isBitcoin) {
      coinObj.deriveAddresses = deriveAddresses;
      if (legacyScanDone || currentWallet?.isLegacyFree) {
        coinObj.isLegacyScanDone = true;
      }
    }
    coinObj = addExistingDeriveAddress(currentWallet, coinObj);
    if (currentWallet.clientId) {
      const masterClientId = getMasterClientId(currentState);
      registerUserAPI({
        coins: [coinObj],
        clientId: currentWallet.clientId,
        masterClientId,
        is_imported: currentWallet?.isBackedup,
      });
    }
    return thunkAPI.fulfillWithValue(coinObj, {
      walletClientId: currentWallet.clientId,
    });
  },
);

// A coin that cannot be read stays as it is, and never holds up the others.
const readCoinOrKeep = async (state, coin, ...options) => {
  try {
    return await getCoinSnapshot(state, coin, ...options);
  } catch (e) {
    const [, , , isHistoryAsked] = options;
    return {
      ...coin,
      isBalanceUnread: true,
      isHistoryUnread: isHistoryAsked || !!coin?.isHistoryUnread,
    };
  }
};

export const refreshCoins = createAsyncThunk(
  'wallets/refreshCoins',
  async (refreshData, thunkAPI) => {
    try {
      const currentState = thunkAPI.getState();
      // Optional wallet override by clientId (refreshAllWalletsCoins refreshes
      // every visible wallet in turn). Default keeps every existing caller on
      // the current wallet. Only the id travels in the thunk arg: the wallet
      // object carries phrase/privateKey and would otherwise sit in the
      // pending/fulfilled/rejected action meta.
      const currentWallet = refreshData?.walletClientId
        ? findWalletByClientId(currentState.wallets, refreshData.walletClientId)
        : selectCurrentWallet(currentState);
      const currentWalletClientId = currentWallet?.clientId;
      const oldCoins = currentWallet?.coins || [];
      const filterCoins = oldCoins.filter(
        item => !!validateSupportedChain(item?.chain_name),
      );
      const allSymbols = oldCoins?.map(item => item.symbol)?.join(',');
      const localCurrency = currentState.settings.localCurrency || 'USD';
      const priceObj = await getPrice(allSymbols, localCurrency);
      const resp = await Promise.all(
        filterCoins.map(coin =>
          readCoinOrKeep(
            currentState,
            coin,
            currentWallet,
            priceObj,
            false,
            false,
            false,
          ),
        ),
      );
      // A Hedera coin saved by an older build as `0.0.N` is migrated to its
      // EVM address on the next refresh; the backend keys coins by address,
      // so re-register it.
      const upgradedCoins = resp.filter(
        (coin, index) =>
          coin?.chain_name === 'hedera' &&
          coin?.address &&
          filterCoins[index]?.address &&
          coin.address !== filterCoins[index].address,
      );
      if (upgradedCoins.length && currentWallet?.clientId) {
        const masterClientId = getMasterClientId(currentState);
        registerUserAPI({
          coins: upgradedCoins,
          clientId: currentWallet.clientId,
          masterClientId,
          is_imported: currentWallet?.isBackedup,
        });
      }
      // The user may have changed the currency while this was running.
      const currencyNow = getLocalCurrency(thunkAPI.getState()) || 'USD';
      return {
        coinData: resp.map(coin =>
          keepRateOfCurrency(coin, localCurrency, currencyNow),
        ),
        currentWalletClientId,
        // As they were when this refresh started.
        startedWith: oldCoins,
      };
    } catch (e) {
      console.error('Error in refreshCoins', e);
      return thunkAPI.rejectWithValue('Something went wrong refreshCoins');
    }
  },
);

export const refreshCurrentCoin = createAsyncThunk(
  'wallets/refreshCurrentCoin',
  async (refreshData, thunkAPI) => {
    const currentState = thunkAPI.getState();
    // Optional wallet override, as an object or by clientId (e.g. the Exchange
    // screen's from-asset can live in a non-current wallet). Default keeps
    // every existing caller on the current wallet.
    const namedWallet = refreshData?.walletClientId
      ? findWalletByClientId(currentState.wallets, refreshData.walletClientId)
      : refreshData?.currentWallet;
    if (refreshData?.walletClientId && !namedWallet) {
      return null;
    }
    const currentWallet = namedWallet || selectCurrentWallet(currentState);
    const currentCoin =
      refreshData?.currentCoin || selectCurrentCoin(currentState);
    const isFetchTransactions = refreshData?.fetchTransaction || false;
    const isFetchUTXOs = refreshData?.fetchUTXOs || false;
    const isFetchStaking = refreshData?.isFetchStaking || false;
    const isFetchUnclaimDeposit = refreshData?.isFetchUnclaimDeposit || false;
    const txHash = refreshData?.txHash || null;
    const isFetchDelegation = refreshData?.isFetchDelegation || false;
    // The parent (gas) coin must come from the same wallet as the coin
    // being refreshed.
    const allCoins = namedWallet
      ? (namedWallet.coins || []).filter(coin => coin?.isInWallet)
      : selectUserCoins(currentState);
    const parentCoin = getNativeCoinByTokenCoin(allCoins, currentCoin);
    const validatedChainName = validateSupportedChain(currentCoin?.chain_name);
    if (!currentCoin || !validatedChainName) {
      console.error('chain not supported');
      return null;
    }
    const symbol = currentCoin?.symbol;
    const localCurrency = currentState.settings.localCurrency || 'USD';
    const priceObj = await getPrice(symbol, localCurrency);
    // The swap form gives its own copy of the coin: that one does not know when
    // the currency changed.
    const {currencyRate} =
      currentWallet?.coins?.find(item => item?._id === currentCoin._id) ||
      currentCoin;
    const updatedCurrentCoin = await readCoinOrKeep(
      currentState,
      {...currentCoin, currencyRate},
      currentWallet,
      priceObj,
      false,
      isFetchTransactions,
      isFetchStaking,
      isFetchUTXOs,
      isFetchUnclaimDeposit,
      txHash,
      isFetchDelegation,
    );
    let updatedNativeCoin;
    if (parentCoin) {
      const parentPriceObj = await getPrice(parentCoin?.symbol, localCurrency);
      updatedNativeCoin = await readCoinOrKeep(
        currentState,
        parentCoin,
        currentWallet,
        parentPriceObj,
        false,
        false,
        false,
      );
    }
    // The user may have changed the currency while this was running.
    const currencyNow = getLocalCurrency(thunkAPI.getState()) || 'USD';
    return {
      updatedCurrentCoin: keepRateOfCurrency(
        updatedCurrentCoin,
        localCurrency,
        currencyNow,
      ),
      updatedNativeCoin: keepRateOfCurrency(
        updatedNativeCoin,
        localCurrency,
        currencyNow,
      ),
      // Lets the reducer write into the wallet that was actually refreshed,
      // and only over the address that was refreshed.
      walletClientId: currentWallet?.clientId,
      refreshedAddress: currentCoin?.address,
      refreshedNativeAddress: parentCoin?.address,
      // To see what changed while this ran, except the lists it asked for.
      startedWith: {currentCoin, nativeCoin: parentCoin},
      askedFields: [
        isFetchTransactions &&
          !updatedCurrentCoin.isHistoryUnread &&
          'transactions',
        isFetchUTXOs && 'UTXOs',
        isFetchStaking && 'staking',
        isFetchStaking && 'stakingInfo',
        isFetchUnclaimDeposit && 'listOfUnClaimedDeposits',
        isFetchDelegation && 'isDelegationAvailable',
        txHash && 'recentTransaction',
      ].filter(Boolean),
    };
  },
);

export const revokeDelegation = createAsyncThunk(
  'wallets/revokeDelegation',
  // `coinId` picks a coin of the current wallet (Home); otherwise the coin on
  // screen. Resolves {status: 'confirmed' | 'pending' | 'maybeSent'}; throws
  // when nothing was sent or the transaction failed.
  async ({coinId} = {}, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const currentWallet = selectCurrentWallet(currentState);
    const currentCoin = coinId
      ? currentWallet?.coins?.find(item => item?._id === coinId)
      : selectCurrentCoin(currentState);
    const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
      currentCoin?.chain_name,
      currentWallet?.clientId,
    )(currentState);
    const nativeCoin = await getCoin(
      currentWallet.phrase,
      currentCoin,
      null,
      currentWallet,
      customRpcUrl,
    );
    let txResponse;
    try {
      txResponse = await nativeCoin.revokeDelegation();
    } catch (e) {
      if (isMaybeSent(e)) {
        return {status: 'maybeSent'};
      }
      throw e;
    }
    if (!txResponse) {
      throw new Error('The network did not accept the transaction.');
    }
    // The transaction is out: an answer that got lost is no failure.
    const result = await waitForSent(() =>
      nativeCoin.waitForConfirmation({
        transaction: txResponse,
        retries: 10,
        interval: 3000,
      }),
    );
    if (result?.status === 'failed') {
      throw new Error('The transaction failed on the network.');
    }
    return {status: result === 'pending' ? 'pending' : 'confirmed'};
  },
);

// Home check for the listed Ethereum accounts still delegated to the batch
// contract. No RPC unless the current wallet's Ethereum address is listed and
// not yet cleared; at most one check per wallet address per 10 minutes (in
// memory, so every app launch checks again) unless `force`. Resolves the notice data, or
// null. An address is marked cleared (persisted) only when the chain shows it
// is no longer delegated to our contract.
const BATCH_DELEGATION_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const lastBatchDelegationCheck = {};

// Gives coins that hold an address that is not their wallet's their own one
// again (helper/foreignAddress.js). Nothing is lost: another wallet here has
// that address and its key, or both stay in the list of the coin. Hidden
// wallets wait until they are open at sign-in.
const repairForeignAddresses = () => async (dispatch, getState) => {
  const wallets = selectVisibleWallets(getState());
  const repairs = await findForeignAddressRepairs(wallets, {
    deriveCoin: (phrase, coin, walletData) =>
      getCoin(phrase, coin, null, walletData),
    derivePath: addCustomDeriveAddressToWallet,
  });
  // An address may have been dropped because a wallet deleted since has it: the
  // next sign-in looks again.
  const clientIds = selectVisibleWallets(getState()).map(
    ({clientId}) => clientId,
  );
  const isWalletGone = wallets.some(
    ({clientId}) => !clientIds.includes(clientId),
  );
  if (!repairs.length || isLocked(getState) || isWalletGone) {
    return;
  }
  const before = getState().wallets.allWallets;
  dispatch(walletsSlice.actions.setRepairedAddresses(repairs));
  if (getState().wallets.allWallets === before) {
    return;
  }
  logger.info('wallet.address_repair', {wallets: repairs.length});
  const after = getState().wallets.allWallets;
  const isAddressChanged = before.some((wallet, index) =>
    wallet.coins?.some(
      (coin, place) => coin?.address !== after[index].coins[place]?.address,
    ),
  );
  if (!isAddressChanged) {
    return;
  }
  showToast({
    type: 'warningToast',
    title: 'Wallet address corrected',
    message: repairs.some(({hasStranger}) => hasStranger)
      ? 'A wallet showed an address that is not its own. It has its own address again. The old one is in the address list of the coin.'
      : 'A wallet showed the address of another of your wallets. It has its own address again. Coins sent to the old one are in the other wallet.',
  });
  dispatch(refreshCoins());
};

// Fixes coins that stored a contract address from the tampered catalog
// (helper/contractRepairs.js). Runs after every unlock in both apps; does
// nothing once repaired. Scheduled payments follow through their slice's
// extraReducer on repairKnownBadContracts. Logs counts only, no addresses.
export const repairWalletContracts = () => (dispatch, getState) => {
  dispatch(repairForeignAddresses()).catch(e =>
    console.error('Error in repairForeignAddresses', e),
  );
  const state = getState();
  const counts = countContractRepairs(
    state?.wallets?.allWallets,
    state?.schedulePayment?.scheduledPayments,
  );
  if (!counts.total) {
    return 0;
  }
  dispatch(walletsSlice.actions.repairKnownBadContracts());
  logger.info('wallet.contract_repair', {
    coins: counts.coinTotal,
    scheduled_payments: counts.scheduled,
    tokens: Object.entries(counts.coins)
      .map(([key, count]) => `${key}:${count}`)
      .join(','),
  });
  return counts.total;
};

export const checkBatchDelegation = createAsyncThunk(
  'wallets/checkBatchDelegation',
  async ({force} = {}, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const currentWallet = selectCurrentWallet(currentState);
    const coin = currentWallet?.coins?.find(
      item => item?.chain_name === 'ethereum' && item?.type === 'coin',
    );
    const address = coin?.address?.toLowerCase();
    if (
      !address ||
      !BATCH_DELEGATION_NOTICE_ADDRESSES.includes(address) ||
      currentState.wallets?.batchDelegationCleared?.[address]
    ) {
      return null;
    }
    const clientId = currentWallet.clientId;
    // Per address: a wallet can switch its Ethereum coin to another derive
    // address, which must not wait out the previous address's window.
    const throttleKey = `${clientId}:${address}`;
    const now = Date.now();
    if (
      !force &&
      now - (lastBatchDelegationCheck[throttleKey] || 0) <
        BATCH_DELEGATION_CHECK_INTERVAL_MS
    ) {
      return null;
    }
    lastBatchDelegationCheck[throttleKey] = now;
    let chainCoin;
    let delegation;
    try {
      const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
        coin.chain_name,
        clientId,
      )(currentState);
      chainCoin = await getCoin(
        currentWallet.phrase,
        coin,
        null,
        currentWallet,
        customRpcUrl,
      );
      delegation = await chainCoin.checkDelegation();
    } catch (e) {
      delegation = null;
    }
    if (!delegation || delegation.error) {
      // Could not read the chain: do not use up the 10-minute window, so the
      // next trigger (foreground, network back) retries.
      delete lastBatchDelegationCheck[throttleKey];
      return null;
    }
    const ours = OLD_BATCH_CONTRACT_ADDRESS.ethereum?.toLowerCase();
    if (
      !delegation.isDelegated ||
      delegation.contractAddress?.toLowerCase() !== ours
    ) {
      thunkAPI.dispatch(markBatchDelegationCleared(address));
      return null;
    }
    let estimatedFee = null;
    try {
      ({estimatedFee} = await chainCoin.estimateRevokeDelegationFee());
    } catch (e) {
      console.warn('revoke delegation fee estimate failed', e?.message);
    }
    return {
      coinId: coin._id,
      address,
      chain_symbol: coin.chain_symbol,
      currencyRate: coin.currencyRate,
      estimatedFee,
    };
  },
);

// After a revoke: re-check until the chain shows the delegation gone (which
// marks the address cleared) instead of waiting for the next Home check. A
// pending or just-mined revoke can still read as delegated for a while. Stops
// early when the user switches to another wallet. Resolves whether the
// address is now cleared.
export const confirmBatchDelegationRemoved = createAsyncThunk(
  'wallets/confirmBatchDelegationRemoved',
  async ({address, attempts = 8, intervalMs = 15000} = {}, thunkAPI) => {
    const key = address?.toLowerCase();
    const isCleared = () =>
      !!thunkAPI.getState().wallets?.batchDelegationCleared?.[key];
    const isCurrentWalletAddress = () =>
      selectCurrentWallet(thunkAPI.getState())
        ?.coins?.find(
          item => item?.chain_name === 'ethereum' && item?.type === 'coin',
        )
        ?.address?.toLowerCase() === key;
    for (let i = 0; i < attempts && key && isCurrentWalletAddress(); i++) {
      if (i > 0) {
        await delay(intervalMs);
      }
      await thunkAPI.dispatch(checkBatchDelegation({force: true}));
      if (isCleared()) {
        return true;
      }
    }
    return isCleared();
  },
);

export const fetchTransactionByHash = createAsyncThunk(
  'wallets/fetchTransactionByHash',
  async ({txHash, currentWallet, currentCoin}, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const localCurrentWallet =
      currentWallet || selectCurrentWallet(currentState);
    const localCurrentCoin = currentCoin || selectCurrentCoin(currentState);
    const validatedChainName = validateSupportedChain(
      localCurrentCoin?.chain_name,
    );
    if (!localCurrentCoin || !validatedChainName || !txHash) {
      return null;
    }
    const recentTransaction = await getSingleTransaction(
      currentState,
      localCurrentCoin,
      localCurrentWallet,
      txHash,
    );

    return {
      recentTransaction,
      coinId: localCurrentCoin._id,
      walletClientId: localCurrentWallet?.clientId,
    };
  },
);

export const syncCoinsWithServer = createAsyncThunk(
  'wallets/syncCoinsWithServer',
  async (_, thunkAPI) => {
    let toastId;
    try {
      toastId = showToast({
        type: 'progressToast',
        title: 'Sync In-progress',
        message: 'New coins are being added to the wallets.',
        autoHide: false,
      });
      const currentState = thunkAPI.getState();
      const resp = await fetchCurrenciesAPI({limit: 200, status: true});
      const newCoins = Array?.isArray(resp?.data?.data) ? resp?.data?.data : [];
      const allWallets = selectAllWallets(currentState) || [];
      const newCoinsOfWallets = [];
      for (let i = 0; i < allWallets?.length; i++) {
        const currentWallet = allWallets[i];
        let allNewCoins = [];
        // No coin can be made without the phrase: the keys of a hidden wallet
        // are not in memory, and a wallet can have lost its keys.
        if (
          !canDeriveAddresses(currentWallet) ||
          currentWallet.hideSettings?.isHidden
        ) {
          continue;
        }
        const allCoins = Array.isArray(currentWallet?.coins)
          ? currentWallet.coins
          : [];
        const needToAddNewCoins = newCoins?.filter(
          item =>
            allCoins.findIndex(
              subItem =>
                // The server can have renamed it.
                (!!item._id && item._id === subItem._id) ||
                (item.chain_name === subItem.chain_name &&
                  item.symbol === subItem.symbol),
            ) === -1,
        );

        for (let i = 0; i < needToAddNewCoins.length; i++) {
          const item = needToAddNewCoins[i];
          const createdCoins = await createCoin(
            currentWallet,
            {...item, isInWallet: true},
            currentState,
          );
          if (createdCoins) {
            allNewCoins.push(createdCoins);
          }
        }
        newCoinsOfWallets.push({
          clientId: currentWallet.clientId,
          coins: allNewCoins,
        });
      }
      showToast({
        type: 'successToast',
        title: 'Sync Successful',
        message: 'New coins are added to the wallets.',
        toastId,
      });
      return {newCoinsOfWallets, catalog: newCoins};
    } catch (e) {
      console.error('Error in sync', e);
      showToast({
        type: 'errorToast',
        title: 'Sync Failed',
        message: 'Something went wrong',
        toastId,
      });
      return thunkAPI.rejectWithValue('Something went wrong while syncing');
    }
  },
);

const generateCoinsAndDeriveAddress = async (
  currentState,
  currentWallet,
  coin,
) => {
  let newCoin = await createCoin(
    currentWallet,
    {...coin, isInWallet: true},
    currentState,
  );
  newCoin = addExistingDeriveAddress(currentWallet, newCoin);
  if (!newCoin) {
    throw new Error(`Failed create new coin: ${coin?.name}`);
  }
  return newCoin;
};

export const addCoinGroup = createAsyncThunk(
  'wallets/addCoinGroup',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    try {
      dispatch(setIsAddingGroup(payload?._id));
      const currentState = thunkAPI.getState();
      const allCoins = selectCoinsForCurrentWallet(currentState);
      const currentWallet = selectCurrentWallet(currentState);
      const currentWalletClientId = selectCurrentWalletClientId(currentState);
      const allCoinsForAdd = Array.isArray(payload?.coins)
        ? payload?.coins
        : [];
      const isValidCoin = allCoinsForAdd.every(
        coin =>
          checkValidChainForWalletImportWithPrivateKey({
            currentWallet,
            currentCoin: coin,
          }) === true,
      );
      if (!isValidCoin) {
        throw new Error('Some coins is missing');
      }
      let newCoins = [];
      const existingCoins = [];
      for (let i = 0; i < allCoinsForAdd.length; i++) {
        const item = allCoinsForAdd[i];
        if (allCoins.some(coin => isSameCoin(coin, item))) {
          existingCoins.push(item);
        } else {
          newCoins.push(item);
        }
      }
      if (newCoins.length) {
        newCoins = await Promise.all(
          newCoins.map(coin =>
            generateCoinsAndDeriveAddress(currentState, currentWallet, coin),
          ),
        );
        if (currentWallet.clientId) {
          const masterClientId = getMasterClientId(currentState);
          registerUserAPI({
            coins: newCoins,
            clientId: currentWallet?.clientId,
            masterClientId,
            is_imported: currentWallet?.isBackedup,
          });
        }
      }
      dispatch(setIsRemovingGroup(payload?._id));
      return {newCoins, existingCoins, currentWalletClientId};
    } catch (e) {
      console.error('Error in add coins', e);
      showToast({
        type: 'errorToast',
        title: 'Group not added',
        message: e?.message,
      });
      dispatch(setIsRemovingGroup(payload?._id));
      return thunkAPI.rejectWithValue(e?.message);
    }
  },
);

export const addOrToggleCoinInWallet = createAsyncThunk(
  'wallets/addOrToggleCoinInWallet',
  async (payload, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const allCoins = selectCoinsForCurrentWallet(currentState);
    const currentWallet = selectCurrentWallet(currentState);
    if (
      !checkValidChainForWalletImportWithPrivateKey({
        currentWallet,
        currentCoin: payload,
      })
    ) {
      console.error('coin chain not match');
      return thunkAPI.rejectWithValue('coin chain not match');
    }
    let isNew = true;
    for (let i = 0; i < allCoins.length; i++) {
      const item = allCoins[i];
      if (item?._id === payload?._id) {
        isNew = false;
        break;
      }
    }
    const walletClientId = currentWallet?.clientId;
    if (!isNew) {
      return {newCoin: null, existingCoinId: payload?._id, walletClientId};
    } else {
      let newCoin = await createCoin(
        currentWallet,
        {...payload, isInWallet: true},
        currentState,
      );
      newCoin = addExistingDeriveAddress(currentWallet, newCoin);

      if (!newCoin) {
        console.error('new coin not created');
        return null;
      }
      if (currentWallet.clientId) {
        const masterClientId = getMasterClientId(currentState);
        registerUserAPI({
          coins: [newCoin],
          clientId: currentWallet?.clientId,
          masterClientId,
          is_imported: currentWallet?.isBackedup,
        });
      }
      return {newCoin, existingCoinId: null, walletClientId};
    }
  },
);

export const handleUnclaimedData = createAsyncThunk(
  'wallets/handleUnclaimedData',
  async (payload, thunkAPI) => {
    const action = payload?.action;
    try {
      const currentState = thunkAPI.getState();
      const currentWallet = selectCurrentWallet(currentState);
      const currentCoin =
        payload?.currentCoin || selectCurrentCoin(currentState);
      const existingCurrentWalletClientId =
        selectCurrentWalletClientId(currentState);
      const existingCoinId = currentCoin?._id;
      const walletPhrase = currentWallet?.phrase;
      if (!walletPhrase) {
        throw new Error('no walletPhrase found');
      }
      const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
        currentCoin?.chain_name,
        currentWallet?.clientId,
      )(currentState);
      const chain = getChain(
        currentCoin?.chain_name,
        walletPhrase,
        customRpcUrl,
      );
      const txData = payload?.txData;

      const response =
        action === 'approve'
          ? await chain.approveClaimDeposit(txData)
          : await chain.rejectClaimDeposit(txData);
      if (response) {
        await delay(2000);
        const removeData = {
          txData,
          existingCurrentWalletClientId,
          existingCoinId,
        };
        thunkAPI.dispatch(removeUnClaimedLightningBTC(removeData));
        thunkAPI.dispatch(
          refreshCurrentCoin({
            currentCoin,
            walletClientId: existingCurrentWalletClientId,
            isFetchUnclaimDeposit: true,
          }),
        );
      } else {
        throw new Error(`Something went wrong in ${action} unclaim`);
      }
    } catch (e) {
      console.error(`Error in handleUnclaimedData (${action})`, e);
      showToast({
        type: 'errorToast',
        title: 'Something went wrong',
        message: e?.message || e,
      });
      return thunkAPI.rejectWithValue(e?.message || 'Unknown error');
    }
  },
);

export const walletConnect = createAsyncThunk(
  'wallets/walletConnect',
  async (payload, thunkAPI) => {
    const {
      chain_name,
      chainId,
      expectedSignerAddress,
      id,
      method,
      signTypeData,
      topic,
      walletAddress,
      domain,
      privateKey,
      reviewedTxDigest,
      reviewedRequestId,
      feeOverrides,
      approvalAmount,
      // What the request screen showed; the signer works the fee out again.
      shownFeeSats,
      shownEvmFee,
      shownFeeUnits,
    } = payload;
    const {
      getWalletConnect,
      recordIssuedBatch,
    } = require('dok-wallet-blockchain-networks/service/walletconnect');
    const connector = getWalletConnect();
    let toastId;
    // A failed error reply (relay down, request already gone) is logged, not
    // thrown: it must not replace the failure the user is about to be shown.
    const respondWithError = async error => {
      try {
        await connector?.respondSessionRequest({
          topic,
          response: {id, jsonrpc: '2.0', error},
        });
      } catch (replyError) {
        logger.warn('walletconnect.error_reply_failed', {
          method,
          chain_name,
          reason: replyError?.message,
        });
      }
    };
    // Whatever happens below, the pending request has been answered (or will
    // be by the error paths), so drop it; scoped by id so it cannot wipe a
    // request that arrived later.
    const clearPending = () =>
      thunkAPI.dispatch(clearWalletConnectTransactionData({id}));

    // A request the dApp has stopped waiting for cannot be answered, and
    // acting on it anyway would sign or send without the dApp ever learning
    // the result (DOKWALLET-WALLET-WEB-1T, approved nine minutes after it
    // arrived). Checked before reviewing anything, and again right before
    // signing or broadcasting, since loading the coin and estimating fees can
    // outlast the expiry. The message replaces the progress toast, if shown.
    const rejectAsExpired = () => {
      logger.warn('walletconnect.request_expired', {
        method,
        chain_name,
        requestId: id,
      });
      showToast({
        type: 'errorToast',
        title: 'Request expired',
        message:
          'The dApp stopped waiting for this request. Ask it to send the request again.',
        toastId,
      });
      clearPending();
      return thunkAPI.rejectWithValue('request_expired');
    };
    // Same namespace check as service/walletconnect.js, repeated before
    // anything is signed.
    if (!isWalletConnectMethodForChain(method, chainId)) {
      logger.warn('walletconnect.method_not_for_chain', {
        method,
        chain_name,
        chainId: chainId != null ? String(chainId) : undefined,
      });
      await respondWithError({
        code: -32601,
        message: `Method ${method} not supported`,
      });
      clearPending();
      return thunkAPI.rejectWithValue('method_not_for_chain');
    }

    if (isWalletConnectRequestExpired(connector, id)) {
      return rejectAsExpired();
    }

    // KIML-002: an EVM transaction or batch approval is bound to the request
    // the user reviewed. Rebuild the canonical tx from the store's pending
    // request (not from the modal's copy) and refuse unless its digest and id
    // match what the modal reviewed. The executor then signs only that object.
    const isBatch = method === ETH_WALLET_SEND_CALLS;
    const isEvmTransaction =
      typeof chainId === 'string' &&
      chainId.startsWith('eip155:') &&
      (isBatch ||
        method === 'eth_sendTransaction' ||
        method === 'eth_signTransaction');
    let canonicalTx = null;
    if (isEvmTransaction) {
      const pending =
        thunkAPI.getState()?.walletConnect?.transactionRequestData;
      let digest = null;
      if (
        pending &&
        pending.id === id &&
        reviewedRequestId === id &&
        pending.chainId === chainId
      ) {
        try {
          canonicalTx = isBatch
            ? buildWalletSendCallsBatch(pending.params?.[0], {
                chainId: pending.chainId,
                account: walletAddress,
              })
            : buildEvmWalletConnectTx(pending.params?.[0], {
                chainId: pending.chainId,
              });
          digest = isBatch
            ? getWalletSendCallsDigest(canonicalTx)
            : getEvmWalletConnectTxDigest(canonicalTx);
        } catch (e) {
          canonicalTx = null;
        }
      }
      if (!canonicalTx || !reviewedTxDigest || digest !== reviewedTxDigest) {
        const message = 'Request changed after review';
        logger.warn('walletconnect.review_mismatch', {
          method,
          chain_name,
          requestId: id,
          pendingId: pending?.id,
        });
        showToast({
          type: 'errorToast',
          title: 'Request changed',
          message:
            'The request changed after it was reviewed. Ask the dApp to send it again.',
        });
        await respondWithError({code: 5000, message});
        clearPending();
        return thunkAPI.rejectWithValue('review_mismatch');
      }
    }
    // The approval amount the user set (helper/walletConnectApprovalEdit):
    // applied to the store's copy of the request only now, after the review
    // check above, and only to an approval of a fungible token. The typed
    // data and the Tron transaction are read from the store, never from the
    // payload, and only when the store's copy is the one the user reviewed
    // (same session, id, chain and method, and the same content as the
    // payload's copy). The fee settings below then apply to the edited tx.
    let editedSignTypeData = null;
    let editedTronTx = null;
    if (approvalAmount != null) {
      let refusedReason = null;
      try {
        const amount = validateWalletConnectApprovalAmount(approvalAmount);
        const state = thunkAPI.getState();
        const pending = state?.walletConnect?.transactionRequestData;
        const isReviewedPending =
          !!pending &&
          pending.id === id &&
          pending.topic === topic &&
          reviewedRequestId === id &&
          pending.chainId === chainId &&
          pending.method === method;
        let request = null;
        if (isEvmTransaction && !isBatch) {
          request = canonicalTx ? {method, tx: canonicalTx} : null;
        } else if (isReviewedPending && EVM_SIGN_REQUEST_HANDLERS[method]) {
          request = {
            method,
            signTypeData: EVM_SIGN_REQUEST_HANDLERS[method](pending.params)
              ?.signTypeData,
          };
        } else if (isReviewedPending && NON_EVM_METHOD_HANDLERS[method]) {
          request = {
            method,
            tronTx: NON_EVM_METHOD_HANDLERS[method](pending.params)
              ?.finaltransactionData,
          };
        }
        const editable = findEditableApproval(request);
        if (!editable) {
          refusedReason = 'request';
        } else if (
          editable.kind !== 'evmApprove' &&
          !isSameReviewedRequest(
            editable.kind,
            request.signTypeData ?? request.tronTx,
            signTypeData,
          )
        ) {
          refusedReason = 'changed';
        } else {
          const token = await checkWalletConnectApprovalToken({
            editable,
            chainName: chain_name,
            coins: selectWalletConnectSignerCoins(pending?.sessionId)(state),
            customRpcUrl: selectWalletConnectCustomRpcUrl(
              pending?.sessionId,
              chain_name,
            )(state),
          });
          if (!token?.fungible) {
            refusedReason = 'token';
          } else {
            const edited = withApprovalAmount(request, amount);
            if (editable.kind === 'evmApprove') {
              canonicalTx = edited;
            } else if (editable.kind === 'tronApprove') {
              const {
                rebuildTronTransaction,
              } = require('dok-wallet-blockchain-networks/helper/tronTxRebuild');
              editedTronTx = rebuildTronTransaction(
                request.tronTx,
                edited.raw_data,
              );
            } else {
              editedSignTypeData = edited;
            }
          }
        }
      } catch (e) {
        refusedReason = e?.field || 'unknown';
      }
      if (refusedReason) {
        const message =
          refusedReason === 'changed'
            ? 'Request changed after review'
            : 'Approval amount not valid';
        logger.warn('walletconnect.approval_edit_refused', {
          method,
          chain_name,
          reason: refusedReason,
        });
        showToast({
          type: 'errorToast',
          title: 'Request not sent',
          message:
            'The approval amount could not be used. Ask the site to send the request again.',
        });
        await respondWithError({code: 5000, message});
        clearPending();
        return thunkAPI.rejectWithValue('approval_amount_invalid');
      }
    }
    // Fee and nonce the user set under Advanced: checked and applied to the
    // store-rebuilt tx only now, after the review check above passed against
    // the dApp's own request. Only a single EVM transaction takes them.
    if (feeOverrides != null) {
      let fieldRefused = null;
      try {
        if (!canonicalTx || isBatch) {
          fieldRefused = 'request';
        } else {
          canonicalTx = applyWalletConnectFeeOverrides(
            canonicalTx,
            validateWalletConnectFeeOverrides(feeOverrides, canonicalTx),
          );
        }
      } catch (e) {
        fieldRefused = e?.field || 'unknown';
      }
      if (fieldRefused) {
        const message = 'Fee settings not valid';
        logger.warn('walletconnect.fee_overrides_refused', {
          method,
          chain_name,
          field: fieldRefused,
        });
        showToast({
          type: 'errorToast',
          title: 'Request not sent',
          message: 'The fee settings are not valid. Check them and try again.',
        });
        await respondWithError({code: 5000, message});
        clearPending();
        return thunkAPI.rejectWithValue('fee_overrides_invalid');
      }
    }
    const effectiveSignerAddress = expectedSignerAddress ?? canonicalTx?.from;
    if (
      effectiveSignerAddress &&
      walletAddress &&
      effectiveSignerAddress.toLowerCase() !== walletAddress.toLowerCase()
    ) {
      const message =
        'The dApp requested a signature from a different address than the connected wallet.';
      logger.warn('walletconnect.wrong_account', {method, chain_name});
      showToast({
        type: 'errorToast',
        title: 'Wrong account',
        message,
      });
      await respondWithError({code: 5000, message});
      clearPending();
      return thunkAPI.rejectWithValue(message);
    }

    // A 32-byte message from a listed account that still has batch sending
    // set up is not signed: such a signature is not tied to a chain. The
    // modal shows the same block; the Home screen offers the fix.
    if (
      EVM_MESSAGE_SIGN_METHODS.includes(method) &&
      reviewEvmSignMessage(signTypeData).digestSized &&
      isBatchDelegationExposed(
        thunkAPI.getState(),
        effectiveSignerAddress || walletAddress,
      )
    ) {
      const message =
        'This account needs a quick update before it can sign this request.';
      logger.warn('walletconnect.sign_refused', {
        method,
        chain_name,
        reason: 'batch_delegated',
      });
      showToast({
        type: 'errorToast',
        title: 'Request not signed',
        message:
          'Switch off batch sending from the Home screen, then try again.',
      });
      await respondWithError({code: 5000, message});
      clearPending();
      return thunkAPI.rejectWithValue('batch_delegated');
    }

    try {
      const currentState = thunkAPI.getState();
      // The wallet the session belongs to, whichever one is open on screen:
      // its coin, its own node, its batch and its refreshed balance.
      const pendingData = currentState?.walletConnect?.transactionRequestData;
      const signerWallet =
        (pendingData?.id === id && pendingData.topic === topic
          ? findWalletConnectOwner(currentState, pendingData.sessionId)
          : null) || selectCurrentWallet(currentState);
      // The session chain decides the coin. Never fall back to whatever coin
      // is selected on screen: that would sign for the wrong chain.
      const signerCoin = resolveWalletConnectCoin({
        walletCoins: signerWallet?.coins,
        chain_name,
        walletAddress,
      });
      if (!signerCoin) {
        throw new Error(`No ${chain_name} coin in this wallet`);
      }
      const nativeCoin = await getNativeCoin(
        currentState,
        signerCoin,
        signerWallet,
      );
      if (!nativeCoin) {
        // Thrown, not returned: the catch answers the dApp and the finally
        // clears the pending request.
        throw new Error(`Unable to load the ${chain_name} coin for signing`);
      }
      // eip155 requests on a chain that also has a native namespace (Hedera)
      // run on its EVM executor; everything else on the chain itself.
      const executor = getWalletConnectExecutor(nativeCoin.chain, chainId);
      const wcMethod = WalletConnectMethods[method];
      // A PSBT the site asks to broadcast is sent by the wallet itself.
      const isBroadcastPsbt =
        wcMethod === 'signPsbt' &&
        !!(Array.isArray(signTypeData) ? signTypeData[0] : signTypeData)
          ?.broadcast;
      // XRP: in the standard form the request says whether the wallet sends it.
      const isSentXrpl =
        method === 'xrpl_signTransaction' &&
        readXrplRequest(signTypeData, method).isSent;
      const isSigningOnly =
        !isBroadcastPsbt &&
        !isSentXrpl &&
        // Named "send" in the methods list, but the site sends it.
        (method === 'polkadot_signTransaction' ||
          [
            'signMessage',
            'signRawTransaction',
            'personalSign',
            'signTypedData',
            'signAllTransactions',
            'signPsbt',
            'getAccounts',
          ].includes(wcMethod));

      toastId = showToast({
        type: 'progressToast',
        title: isSigningOnly ? 'Signing request' : 'Sending transaction',
        message: 'Please wait...',
        autoHide: false,
      });

      let tx;
      let confirmation;
      if (isBatch) {
        const calls = canonicalTx.calls.map(call => ({
          ...call,
          value: BigInt(call.value),
        }));
        const {nonce, gasFee, estimateGas, maxPriorityFeePerGas} =
          await nativeCoin.chain.getEstimateFeeForBatchTransaction({
            calls,
            privateKey,
            isFetchNonce: true,
          });
        if (isWalletConnectRequestExpired(connector, id)) {
          return rejectAsExpired();
        }
        const res = await nativeCoin.chain.sendBatchTransaction({
          calls,
          privateKey,
          nonce,
          gasFee,
          estimateGas,
          maxPriorityFeePerGas,
          shownFee: shownEvmFee ?? null,
        });
        tx = getHashString(res, chain_name);
        // Broadcast success isn't transaction success — the batch is one
        // atomic on-chain call, so wait for it to mine before telling the
        // dApp it succeeded, otherwise a revert gets reported as a win.
        confirmation = await waitForSent(() =>
          nativeCoin.waitForConfirmation({
            transaction: res,
            interval: 5000,
            retries: 15,
          }),
        );
        if (confirmation?.status === 'failed') {
          throw new Error('Your batch transaction failed on the network.');
        }
      } else {
        if (typeof executor?.[wcMethod] !== 'function') {
          throw new Error(`Unsupported WalletConnect method: ${method}`);
        }
        if (isWalletConnectRequestExpired(connector, id)) {
          return rejectAsExpired();
        }
        // A site origin signed into a message (aptos_signMessage
        // `application`) must be one WalletConnect Verify confirmed for this
        // request. It is read from the store's pending request; `domain` is
        // the URL the dApp claims in its metadata.
        const pendingRequest =
          thunkAPI.getState()?.walletConnect?.transactionRequestData;
        // The request on screen: ids are unique only within one session.
        const isPendingRequest =
          !!pendingRequest &&
          pendingRequest.id === id &&
          pendingRequest.topic === topic;
        const verify = isPendingRequest
          ? getWalletConnectVerifyStatus(pendingRequest.verifyContext)
          : null;
        const verifiedOrigin =
          verify?.status === 'verified' ? verify.origin : undefined;
        // Also set for a request sent from another domain than the site
        // registered, or by a site Verify flags as a scam: a signature bound
        // to a site (ton_signData) then names where the request really came
        // from.
        const requestOrigin = isPendingRequest
          ? getWalletConnectRequestOrigin(pendingRequest.verifyContext) ||
            undefined
          : undefined;
        // Without the request on screen there is no origin to name, and the
        // signer would fall back to the URL the dApp claims: nothing is
        // signed then.
        if (method === 'ton_signData' && !isPendingRequest) {
          logger.warn('walletconnect.review_mismatch', {
            method,
            chain_name,
            requestId: id,
            pendingId: pendingRequest?.id,
          });
          showToast({
            type: 'errorToast',
            title: 'Request changed',
            message:
              'The request changed after it was reviewed. Ask the dApp to send it again.',
          });
          await respondWithError({
            code: 5000,
            message: 'Request changed after review',
          });
          clearPending();
          return thunkAPI.rejectWithValue('review_mismatch');
        }
        // Bitcoin: the other addresses of the same coin in the session's own
        // wallet, the ones the request screen showed.
        const bitcoinAccount = isPendingRequest
          ? getBitcoinAccount({
              coins: selectWalletConnectSignerCoins(pendingRequest.sessionId)(
                thunkAPI.getState(),
              ),
              chain_name,
              address: walletAddress,
            })
          : null;
        const signedTransactionData = canonicalTx || editedTronTx;
        tx = await executor[wcMethod]({
          payload: signedTransactionData
            ? {...payload, transactionData: signedTransactionData}
            : payload,
          chain_name,
          chainId,
          domain,
          verifiedOrigin,
          requestOrigin,
          signTypeData: editedTronTx ?? editedSignTypeData ?? signTypeData,
          privateKey: privateKey,
          ...(bitcoinAccount ? {bitcoinAccount} : {}),
          ...(shownFeeSats != null ? {shownFeeSats} : {}),
          ...(shownFeeUnits != null ? {shownFeeUnits} : {}),
          // Null: the screen had none, which the signer must know.
          ...(canonicalTx ? {shownFee: shownEvmFee ?? null} : {}),
          ...(isSentXrpl
            ? {
                onPending: () => {
                  confirmation = 'pending';
                },
              }
            : {}),
        });
      }

      if (tx) {
        if (isBatch) {
          // Before the reply: the dApp polls wallet_getCallsStatus with this
          // id as soon as it has it, and only recorded batches are answered.
          recordIssuedBatch({
            topic,
            chainId,
            id: tx,
            walletClientId: signerWallet?.clientId,
          });
        }
        let resultDelivered = true;
        try {
          await connector?.respondSessionRequest({
            topic,
            response: {id, result: tx, jsonrpc: '2.0'},
          });
        } catch (replyError) {
          // What was signed or sent is already out. Falling through to the
          // "Transaction failed" path here would invite a second send; the
          // dApp only missed the result (typically: the request expired
          // while it was being signed).
          resultDelivered = false;
          logger.warn('walletconnect.result_reply_failed', {
            method,
            chain_name,
            reason: replyError?.message,
          });
        }
        if (!resultDelivered) {
          showToast({
            type: 'warningToast',
            title: isSigningOnly
              ? 'Signature not delivered'
              : 'Transaction sent',
            message: isSigningOnly
              ? 'The dApp did not receive the signature. Ask it to send the request again.'
              : 'The dApp did not receive the result. Check the explorer before trying again.',
            toastId,
          });
        } else {
          let successTitle = 'Transaction submitted';
          let successMessage = 'Your transaction was sent successfully';
          if (confirmation === 'pending') {
            successTitle = 'Transaction pending';
            successMessage =
              'Transaction is taking longer than expected. Please check again later.';
          } else if (isSigningOnly) {
            successTitle = 'Signed';
            successMessage = 'The signature was returned to the dApp';
          }
          showToast({
            type: confirmation === 'pending' ? 'warningToast' : 'successToast',
            title: successTitle,
            message: successMessage,
            toastId,
          });
        }
        if (isBatch || isSentXrpl || wcMethod === 'sendRawTransaction') {
          // Only an EVM hash string is a usable transaction id for the coin's
          // own history lookup; other chains return protocol-specific objects.
          const txHash =
            typeof tx === 'string' && isEVMChain(chain_name) ? tx : null;
          refreshCoinData(thunkAPI, signerCoin, txHash, signerWallet?.clientId);
        }
      } else {
        // Otherwise the dApp's request is left unanswered forever — no
        // result and no error were ever sent back over the session.
        await respondWithError({
          code: 5000,
          message: 'Failed to obtain transaction hash',
        });
        showToast({
          type: 'errorToast',
          title: 'Transaction failed',
          message: 'Unable to submit transaction. Please try again.',
          toastId,
        });
      }
      return tx;
    } catch (e) {
      // Never the payload: it carries privateKey, signTypeData, transactionData.
      captureError(e, {
        tags: {
          area: 'walletconnect',
          method,
          chain_name,
          chainId: chainId != null ? String(chainId) : undefined,
        },
      });
      // Chains attach a protocol error (HIP-820 code 9000 + node status) when
      // the dApp needs more than the generic failure.
      await respondWithError(toWalletConnectError(e));
      const maybeSent = isMaybeSent(e);
      showToast({
        type: 'errorToast',
        title: maybeSent ? MAYBE_SENT_TITLE : 'Transaction failed',
        message: maybeSent
          ? MAYBE_SENT_MESSAGE
          : e?.status?.toString?.() || e?.message || 'Transaction error',
        toastId,
      });
      return thunkAPI.rejectWithValue(e?.message || 'Unknown error');
    } finally {
      clearPending();
    }
  },
);

// A WalletConnect request the dApp has given up on: WalletKit no longer lists
// it, or it is past its expiryTimestamp (seconds). WalletKit's expirer only
// runs while the relay is connected, so after the page was offline or
// backgrounded an expired request can still be listed. When the connector
// cannot tell (no listing API, or the listing throws), the request is treated
// as live, which is what the thunk always did.
const isWalletConnectRequestExpired = (connector, id) => {
  let pending;
  try {
    pending = connector?.getPendingSessionRequests?.();
  } catch (e) {
    return false;
  }
  if (!Array.isArray(pending)) {
    return false;
  }
  const record = pending.find(item => String(item?.id) === String(id));
  if (!record) {
    return true;
  }
  const expiry = Number(record?.params?.request?.expiryTimestamp);
  return Number.isFinite(expiry) && expiry * 1000 <= Date.now();
};

// Attributes describing a send for logs/issues. Deliberately excludes
// addresses and amounts, which together with user.id would be identifying.
const describeSendForLogs = txData => ({
  chain: txData?.currentCoin?.chain_name,
  symbol: txData?.currentCoin?.symbol,
  is_token: !!(txData?.contractAddress || txData?.currentCoin?.contractAddress),
  is_exchange: !!txData?.isExchange,
  is_staking: !!(txData?.isCreateStaking || txData?.isCreateVote),
});

const classifySendRejection = message => {
  if (!message) {
    return null;
  }
  if (isSwapBlockingError(message)) {
    return 'quote_expired';
  }
  if (message.includes('transaction underpriced')) {
    return 'fee_too_low';
  }
  if (message === 'polkadot_receiver_should_1_dot') {
    return 'polkadot_min_balance';
  }
  if (HEDERA_USER_MESSAGES.includes(message)) {
    return 'hedera_precondition';
  }
  if (message.startsWith(SOLANA_PREFLIGHT_REJECTED_PREFIX)) {
    return 'solana_preflight';
  }
  if (
    message === 'could not coalesce error' ||
    message.includes('nonce too low')
  ) {
    return 'already_sent';
  }
  return null;
};

// Tells the caller (`txData.onSent`) that the payment left the wallet, before
// the confirmation wait: {tx_hash}, or {tx_hash: '', maybeSent: true} when
// the broadcast's answer was lost. The caller's own work never fails a send.
const reportSent = (txData, tx_hash) => {
  try {
    txData?.onSent?.(tx_hash ? {tx_hash} : {tx_hash: '', maybeSent: true});
  } catch (e) {
    console.error('onSent failed', e?.message);
  }
};

// A swap, a sale or the payment link of a site waits for one payment. When the
// first press on its page got no answer and the next one finds that payment on
// the ledger (`sentHash`), it is this payment: it goes on as sent, because
// "Press Send again" would pay for the same order twice. Two swaps can have the
// same deposit address, amount and memo: a payment counts only for the swap it
// was made for (`swapOfLostPayment`).
const swapOfLostPayment = new Map();
const sendOnce = async (txData, transferData, send) => {
  try {
    return await send();
  } catch (e) {
    const isAwaited = transferData?.isOrder || txData?.isForSite;
    const isOfOtherSwap =
      swapOfLostPayment.has(e?.sentHash) &&
      swapOfLostPayment.get(e.sentHash) !== transferData?.exchangeHistoryId;
    if (
      e?.sentHash &&
      transferData?.isAnswerLost &&
      isAwaited &&
      !isOfOtherSwap
    ) {
      return e.sentHash;
    }
    throw e;
  }
};

// Payments after which the coin has other stakes.
const STAKING_CHANGES = [
  'isCreateStaking',
  'isWithdrawStaking',
  'isDeactivateStaking',
  'isStakingRewards',
  'isCreateVote',
];

// The payment as the details page shows it until the network has it.
const buildPendingTransaction = ({
  txData,
  currentCoin,
  tx_hash,
  amount,
  rewardSymbol,
}) => ({
  amount,
  to: txData?.to,
  from: txData?.from || currentCoin?.address,
  status: 'PENDING',
  date: new Date().toISOString(),
  link: tx_hash,
  // A reward can be in another coin than the staked one (COMP for USDC); we
  // have no rate for it.
  ...(rewardSymbol ? {rewardSymbol} : {totalCourse: txData?.totalCourse}),
  url: getExplorerTxUrl(currentCoin?.chain_name, tx_hash),
  currentCoin: currentCoin,
  isBatchTransaction: txData?.isBatchTransaction || false,
  isCreateStaking: txData?.isCreateStaking || false,
  isWithdrawStaking: txData?.isWithdrawStaking || false,
  isDeactivateStaking: txData?.isDeactivateStaking || false,
  isStakingRewards: txData?.isStakingRewards || false,
  isCreateVote: txData?.isCreateVote || false,
  ...(txData?.isBatchTransaction && {
    transactionsData: txData?.transactionsData,
  }),
  ...((txData?.isCreateStaking ||
    txData?.isWithdrawStaking ||
    txData?.isDeactivateStaking ||
    txData?.isStakingRewards) && {
    validatorPubKey: txData?.validatorPubKey,
    validatorName: txData?.validatorName,
    resourceType: txData?.resourceType,
  }),
  ...(txData?.isCreateVote && {
    displayValidators: txData?.displayValidators,
  }),
});

// Everyone a payment went to, for the look-alike warning (see
// computeNextAddresses).
const getReceivers = ({txData, transferData}) =>
  [
    {chain_name: txData?.currentCoin?.chain_name, address: txData?.to},
    ...(txData?.isBatchTransaction ? txData?.transactionsData ?? [] : []).map(
      item => ({
        chain_name: item?.coinInfo?.chain_name,
        address: item?.transferData?.toAddress,
      }),
    ),
    txData?.isExchange ? transferData?.payoutReceiver : null,
  ].filter(receiver => receiver?.address);

// Opens the payment, or the swap it belongs to, from a message. The paying
// wallet need not be the open one (a swap, a sale).
const viewTransactionProps = ({
  txData,
  transferData,
  transaction,
  walletClientId,
}) => {
  if (!txData?.isExchange) {
    return {
      onViewTransaction: () => {
        MainNavigation.navigate({
          name: 'TransactionDetails',
          params: {transaction, walletClientId},
        });
      },
    };
  }
  // exchangeHistoryId is the backend record's Mongo _id (historyId from
  // /create-exchange) — the only id valid for every provider; it is null when
  // the backend skipped persisting the swap.
  const transactionId = transferData?.exchangeHistoryId;
  return transactionId
    ? {
        onViewTransaction: () => {
          MainNavigation.navigate({
            name: 'ExchangeTransactionDetails',
            params: {transactionId, walletClientId},
          });
        },
      }
    : {};
};

// Keeps a payment that left the wallet, or may have, until the history of its
// address settles it (EVM). `sent` is what this app signed.
const savePendingPayment = (thunkAPI, currentCoin, tx_hash) => {
  if (!isPendingTransactionSupportedChain(currentCoin?.chain_name)) {
    return;
  }
  const sent = getLocallySignedEvmTransaction(tx_hash);
  thunkAPI.dispatch(
    addPendingTransactions({
      key: createPendingTransactionKey({
        chain_name: currentCoin?.chain_name,
        symbol: currentCoin?.symbol,
        address: currentCoin?.address,
      }),
      value: {
        hash: tx_hash,
        date: new Date().toISOString(),
        // Another token of this network can have the same symbol.
        contractAddress: currentCoin?.contractAddress || null,
        ...(sent ? {sent} : {}),
      },
    }),
  );
};

export const sendFunds = createAsyncThunk(
  'wallets/sendFunds',
  async (txData, thunkAPI) => {
    let toastId;
    let transferData;
    let payingWalletClientId;
    // Fire-and-forget swap-history bookkeeping: reports the broadcast
    // hash (and later the DEX outcome) against the backend record
    // created by /create-exchange. Must never block or fail the send.
    const reportExchangeHistory = payload => {
      if (txData?.isExchange && transferData?.exchangeHistoryId) {
        reportExchangeTransactionHash(transferData.exchangeHistoryId, {
          walletClientId: payingWalletClientId,
          ...payload,
        }).catch(e =>
          console.error('Failed to report exchange history', e?.message),
        );
      }
    };
    try {
      //const {walletName, phrase} = walletData;
      const currentState = thunkAPI.getState();
      thunkAPI.dispatch(setCurrentTransferSubmitting(true));
      const navigation = txData?.navigation;
      const router = txData?.router;
      const currentCoin = txData?.currentCoin;
      const currentWallet = txData?.currentWallet;
      // Some chains (Cardano, THORChain, Filecoin) sign with the phrase they are
      // given, so it is the phrase of the wallet that pays: a swap or a sale can
      // come from another wallet than the active one.
      const {wallet: payingWallet, coin: payingCoin} =
        txData?.isBatchTransaction
          ? findBatchPayer(currentState, txData?.transactionsData?.[0])
          : {
              wallet: requirePayingWallet(
                currentState,
                currentCoin,
                currentWallet,
              ),
              coin: currentCoin,
            };
      payingWalletClientId = payingWallet?.clientId;
      const nativeCoin = await getNativeCoin(
        currentState,
        payingCoin,
        payingWallet,
      );
      if (!nativeCoin) {
        // Thrown, not returned: the catch ends the loading and tells the user.
        throw notSentError(NETWORK_NOT_AVAILABLE_MESSAGE);
      }
      const phrase = payingWallet?.phrase;
      transferData = getTransferData(currentState);
      // Last line of client-side quote freshness before anything is signed:
      // the Transfer screen enforces the same window at its button and
      // confirm modal, but the user can still race the boundary. The chains'
      // own broadcast-time simulation remains the authoritative guard.
      if (
        txData?.isExchange &&
        transferData?.quoteCreatedAt &&
        transferData?.quoteTtlSeconds &&
        Date.now() >=
          transferData.quoteCreatedAt + transferData.quoteTtlSeconds * 1000
      ) {
        thunkAPI.dispatch(setCurrentTransferSubmitting(false));
        showToast({
          type: 'errorToast',
          title: 'Swap not sent',
          message: SWAP_QUOTE_EXPIRED_ERROR,
        });
        if (navigation) {
          navigation?.goBack?.();
        } else if (router) {
          router.back();
        }
        return;
      }
      const changedOrder = getChangedOrderProblem(
        transferData,
        currentState.exchange,
        !!txData?.isExchange,
      );
      if (changedOrder) {
        throw notSentError(changedOrder);
      }
      if (txData?.isBatchTransaction && txData?.transactionsData) {
        await fetchBatchTransactionBalances(
          txData?.transactionsData,
          currentState,
          true,
        );
      }

      //
      const res = txData?.isCreateStaking
        ? await nativeCoin.createStaking({
            from: txData?.from,
            amount: txData.amount,
            gasFee: transferData?.gasFee,
            estimateGas: transferData?.estimateGas,
            nonce: txData?.nonce ?? transferData?.nonce,
            transactionFee: transferData?.transactionFee,
            phrase,
            validatorPubKey: txData?.validatorPubKey,
            numberOfStakeAccount: txData?.numberOfStakeAccount,
            stakingBalance: txData?.stakingBalance,
            resourceType: txData?.resourceType,
            memo: txData?.memo,
            stakingProviderName: txData?.stakingProviderName,
          })
        : txData?.isCreateVote
        ? await nativeCoin.createStakingWithValidator({
            from: txData?.from,
            amount: txData.amount,
            gasFee: transferData?.gasFee,
            estimateGas: transferData?.estimateGas,
            nonce: txData?.nonce ?? transferData?.nonce,
            transactionFee: transferData?.transactionFee,
            phrase,
            validatorPubKey: txData?.validatorPubKey,
            numberOfStakeAccount: txData?.numberOfStakeAccount,
            stakingBalance: txData?.stakingBalance,
            resourceType: txData?.resourceType,
            selectedVotes: txData?.selectedVotes,
            memo: txData?.memo,
          })
        : txData?.isDeactivateStaking
        ? await nativeCoin.deactivateStaking({
            from: txData?.from,
            amount: txData.amount,
            tokenDecimals: txData?.currentCoin?.decimal,
            contractAddress: txData?.currentCoin?.contractAddress,
            gasFee: transferData?.gasFee,
            maxPriorityFeePerGas: transferData?.maxPriorityFeePerGas,
            isMax: transferData?.isMax,
            estimateGas: transferData?.estimateGas,
            transactionFee: transferData?.transactionFee,
            nonce: txData?.nonce ?? transferData?.nonce,
            phrase,
            validatorPubKey: txData?.validatorPubKey,
            stakingAddress: txData?.stakingAddress,
            resourceType: txData?.resourceType,
            memo: txData?.memo,
            stakingProviderName: txData?.stakingProviderName,
            isMaxCheckbox: transferData?.isMaxCheckbox,
          })
        : txData?.isWithdrawStaking
        ? await nativeCoin.withdrawStaking({
            from: txData?.from,
            amount: txData.amount,
            gasFee: transferData?.gasFee,
            estimateGas: transferData?.estimateGas,
            transactionFee: transferData?.transactionFee,
            phrase,
            validatorPubKey: txData?.validatorPubKey,
            stakingAddress: txData?.stakingAddress,
            memo: txData?.memo,
          })
        : txData?.isStakingRewards
        ? await nativeCoin.stakingRewards({
            from: txData?.from,
            amount: txData.amount,
            gasFee: transferData?.gasFee,
            estimateGas: transferData?.estimateGas,
            nonce: txData?.nonce ?? transferData?.nonce,
            transactionFee: transferData?.transactionFee,
            phrase,
            validatorPubKey: txData?.validatorPubKey,
            stakingAddress: txData?.stakingAddress,
            memo: txData?.memo,
            stakingProviderName: txData?.stakingProviderName,
            contractAddress: txData?.currentCoin?.contractAddress,
          })
        : txData?.isBatchTransaction
        ? await nativeCoin.sendBatchTransaction({
            calls: txData.calls,
            gasFee: transferData?.gasFee,
            maxPriorityFeePerGas: transferData?.maxPriorityFeePerGas,
            estimateGas: transferData?.estimateGas,
            nonce: txData?.nonce ?? transferData?.nonce,
            transactionFee: transferData?.transactionFee,
          })
        : txData?.isExchange && isDexSwap(transferData?.swapData)
        ? // The exchange provider quoted calldata to execute (a DEX aggregator
          // route) rather than a deposit address, so this is a contract call,
          // not a transfer. Exchanges without swapData fall through to send().
          await nativeCoin.swap({
            swapData: transferData?.swapData,
            to: txData.to,
            amount: txData.amount,
            gasFee: transferData?.gasFee,
            maxPriorityFeePerGas: transferData?.maxPriorityFeePerGas,
            isMax: transferData?.isMax,
            estimateGas: transferData?.estimateGas,
            nonce: txData?.nonce ?? transferData?.nonce,
            transactionFee: transferData?.transactionFee,
            maxNetworkFee: transferData?.maxNetworkFee,
            payout: transferData?.swapPayout,
          })
        : await sendOnce(txData, transferData, () =>
            nativeCoin.send({
              to: txData.to,
              amount: txData.amount,
              gasFee: transferData?.gasFee,
              maxPriorityFeePerGas: transferData?.maxPriorityFeePerGas,
              isMax: transferData?.isMax,
              estimateGas: transferData?.estimateGas,
              nonce: txData?.nonce ?? transferData?.nonce,
              transactionFee: transferData?.transactionFee,
              maxNetworkFee: transferData?.maxNetworkFee,
              phrase,
              memo: txData?.memo,
              selectedUTXOs: transferData?.selectedUTXOs,
            }),
          );
      let confirmTransaction;

      if (res) {
        if (navigation) {
          navigation.popTo('Sidebar', {
            screen: 'Home',
          });
        } else if (router) {
          router.replace('/home');
        }
        thunkAPI.dispatch(clearSelectedUTXOs());
        thunkAPI.dispatch(setCurrentTransferSubmitting(false));
        const batchTransactionChainName =
          txData?.transactionsData?.[0]?.coinInfo?.chain_name;
        const batchTransactionChainAddress =
          txData?.transactionsData?.[0]?.coinInfo?.address;
        const batchTransactionWalletId =
          txData?.transactionsData?.[0]?.wallet_id;
        if (
          txData?.isBatchTransaction &&
          batchTransactionChainName &&
          batchTransactionChainAddress &&
          batchTransactionWalletId
        ) {
          thunkAPI.dispatch(
            clearTransactionsForSelectedChain({
              chain_name: batchTransactionChainName,
              address: batchTransactionChainAddress,
              wallet_id: batchTransactionWalletId,
            }),
          );
        }

        let tx_hash = getHashString(res, currentCoin?.chain_name);
        reportSent(txData, tx_hash);
        // Broadcast can yield a non-hash value (e.g. an array of mempool
        // candidates) — never report those; the confirmation report below
        // carries the receipt's hash instead.
        if (isPlausibleTxHash(tx_hash)) {
          reportExchangeHistory({from_tx_hash: tx_hash});
        }
        // `sent`: what this app signed, read from the signed bytes (EVM). A
        // later "Speed up" re-signs this, not what a node reports, and the
        // messages below show its amount.
        const sent = getLocallySignedEvmTransaction(tx_hash);
        const sentAmount =
          getSignedPaymentAmount(sent, currentCoin) ?? txData?.amount;
        const pendingTransaction = buildPendingTransaction({
          txData,
          currentCoin,
          tx_hash,
          amount: sentAmount,
          rewardSymbol: transferData?.rewardSymbol,
        });
        toastId = showToast({
          type: 'progressToast',
          title: `${
            txData?.isExchange ? 'Exchange ' : ''
          }Transaction In-progress`,
          message: `Your ${
            txData?.isExchange ? 'exchange' : ''
          } transaction submitted successfully. Once the transaction completed you will be notified.`,
          autoHide: false,
          props: viewTransactionProps({
            txData,
            transferData,
            transaction: pendingTransaction,
            walletClientId: payingWalletClientId,
          }),
        });
        savePendingPayment(thunkAPI, currentCoin, tx_hash);
        confirmTransaction = await waitForSent(() =>
          nativeCoin.waitForConfirmation({
            transaction: res,
            interval: 5000,
            retries: 15,
          }),
        );
        // The receipt's hash is the tx that actually mined — on a replaced
        // (sped-up / same-nonce sibling) transaction it differs from the
        // broadcast hash reported above, and the backend accepts it as the
        // authoritative correction alongside the terminal status.
        const confirmedHash =
          typeof confirmTransaction === 'object'
            ? confirmTransaction?.hash
            : undefined;
        const confirmedHashPayload = isPlausibleTxHash(confirmedHash)
          ? {from_tx_hash: confirmedHash}
          : {};
        const recordReceivers = () =>
          getReceivers({txData, transferData}).forEach(receiver =>
            thunkAPI.dispatch(recordSentAddress(receiver)),
          );
        if (confirmTransaction === 'pending') {
          recordReceivers();
          showToast({
            type: 'warningToast',
            title: 'Transaction pending',
            message: 'Transaction take too long. Please check again later',
            toastId,
          });
        } else if (confirmTransaction?.status === 'dropped') {
          // The chain reported the broadcast transaction can provably never
          // land (Solana: blockhash expired with no trace of the signature),
          // so nothing was sent and retrying is safe.
          showToast({
            type: 'errorToast',
            title: 'Transaction not sent',
            message:
              'The network did not process this transaction. No funds were sent. Please try again.',
            toastId,
          });
        } else if (confirmTransaction?.status === 'failed') {
          // DEX swaps have no provider-side status API (the on-chain result
          // IS the outcome), so the app is the source of truth here. The
          // backend only accepts this for DEX providers.
          if (isDexSwap(transferData?.swapData)) {
            reportExchangeHistory({status: 'failed', ...confirmedHashPayload});
          }
          showToast({
            type: 'errorToast',
            title: 'Transaction Failed',
            message:
              confirmTransaction.message ??
              'Your transaction failed on the network. Please try again.',
            toastId,
          });
        } else if (confirmTransaction) {
          if (isDexSwap(transferData?.swapData)) {
            reportExchangeHistory({
              status: 'completed',
              ...confirmedHashPayload,
            });
          }
          recordReceivers();
          // The coins of the swap came with this transaction only when it was
          // to pay them out; otherwise the provider sends them later.
          const isOnlyDeposit = txData?.isExchange && !transferData?.swapPayout;
          const unstakingNote = txData?.isDeactivateStaking
            ? getUnstakingNote(txData.stakingProviderName)
            : '';
          showToast({
            type: 'successToast',
            title: isOnlyDeposit
              ? 'Deposit sent'
              : txData?.isExchange
              ? 'Exchange Successful'
              : unstakingNote
              ? 'Unstaking requested'
              : 'Transaction Successful',
            message: `Your transaction completed successfully. ${
              isOnlyDeposit
                ? `You sent ${sentAmount} ${txData?.currentCoin?.symbol} to the swap provider. The swap is done when the provider has paid out.`
                : txData?.isExchange
                ? `You just exchanged: ${sentAmount} ${txData?.currentCoin?.symbol}`
                : txData?.isBatchTransaction
                ? 'Batch transactions are completed successfully.'
                : txData?.isCreateStaking
                ? `Your staking : ${txData?.amount} ${txData?.currentCoin?.symbol} will be reflects in couple of minutes.`
                : txData?.isCreateVote
                ? 'Your Votes is submitted successfully'
                : txData?.isStakingRewards
                ? `You claimed: ${sentAmount} ${
                    transferData?.rewardSymbol || txData?.currentCoin?.symbol
                  }`
                : unstakingNote
                ? `You asked for ${sentAmount} ${txData?.currentCoin?.symbol} back. ${unstakingNote}`
                : txData?.isWithdrawStaking || txData?.isDeactivateStaking
                ? `Your unstaking of ${sentAmount} ${txData?.currentCoin?.symbol} went through.`
                : `You just sent: ${sentAmount} ${txData?.currentCoin?.symbol}`
            }`,
            toastId,
            props: viewTransactionProps({
              txData,
              transferData,
              transaction: {...pendingTransaction, status: 'SUCCESS'},
              walletClientId: payingWalletClientId,
            }),
          });
        }
        // refreshCurrentCoin replaces the wallet coin with a snapshot built
        // from what it is given, so it gets the live coin of the wallet that
        // paid. The wait above is long: another wallet may be open by now. (A
        // batch's currentCoin is only coinInfo, a slim snapshot of the first
        // item's coin: no deriveAddresses, add-time address.)
        const liveWallet = findWalletByClientId(
          thunkAPI.getState().wallets,
          payingWallet?.clientId,
        );
        const liveCoin = liveWallet?.coins?.find(
          item => item?._id === currentCoin?._id,
        );
        if (liveCoin) {
          refreshCoinData(thunkAPI, liveCoin, tx_hash, liveWallet.clientId);
          // The list of stakes is only loaded when it is asked for.
          if (STAKING_CHANGES.some(field => txData?.[field])) {
            thunkAPI.dispatch(
              refreshCurrentCoin({
                currentCoin: liveCoin,
                walletClientId: liveWallet.clientId,
                isFetchStaking: true,
              }),
            );
          }
        } else {
          thunkAPI.dispatch(
            refreshCoins({walletClientId: liveWallet?.clientId}),
          );
        }
        const isDropped = confirmTransaction?.status === 'dropped';
        const status =
          confirmTransaction === 'pending'
            ? 2
            : confirmTransaction?.status === 'failed' || isDropped
            ? 1
            : 3;
        // No addresses or amounts next to user.id, and no hash of a payment
        // that worked: support needs only the failed ones.
        if (isDropped) {
          logger.warn('send.dropped', {
            ...describeSendForLogs(txData),
            tx_hash,
          });
        } else {
          logger.info('send.submitted', {
            ...describeSendForLogs(txData),
            status,
            ...(status === 1 ? {tx_hash} : {}),
          });
        }
        return {tx_hash, status};
      } else {
        thunkAPI.dispatch(setCurrentTransferSubmitting(false));
        console.error('Something went wrong');
        showToast({
          type: 'errorToast',
          title: 'Something Went wrong',
          autoHide: true,
          toastId,
        });
        return {tx_hash: '', status: 1};
      }
    } catch (e) {
      console.error('Error in send fund', e);
      thunkAPI.dispatch(setCurrentTransferSubmitting(false));
      // Expected refusals (stale quote, chain preconditions) are warnings;
      // everything else is a defect worth an issue.
      const rejectedReason = classifySendRejection(e?.message);
      if (rejectedReason) {
        logger.warn('send.rejected', {
          ...describeSendForLogs(txData),
          reason: rejectedReason,
        });
      } else {
        const sendAttrs = describeSendForLogs(txData);
        captureError(e, {
          tags: {
            area: 'send',
            chain: sendAttrs.chain,
            symbol: sendAttrs.symbol,
          },
          extra: sendAttrs,
        });
      }
      const maybeSent = isMaybeSent(e);
      if (isSwapBlockingError(e?.message) && !maybeSent) {
        // Expired quote caught before anything was signed/broadcast — same
        // handling on every chain: no failed-transaction record, back to the
        // Exchange screen for a fresh quote (the on-chain allowance persists,
        // so redoing the swap skips the approval sheet).
        showToast({
          type: 'errorToast',
          title: 'Swap not sent',
          message: e.message,
        });
        // navigation/router consts live inside the try block — read from
        // txData here in the catch.
        if (txData?.navigation) {
          txData.navigation.goBack?.();
        } else if (txData?.router) {
          txData.router.back();
        }
        return;
      }
      // The broadcast step failed, but the network may have the payment:
      // never call it failed, or the user may pay twice.
      if (maybeSent) {
        const currentCoin = txData?.currentCoin;
        const tx_hash = e.txHash;
        showToast({
          type: 'errorToast',
          title: MAYBE_SENT_TITLE,
          message: MAYBE_SENT_MESSAGE,
          ...(tx_hash
            ? {
                props: viewTransactionProps({
                  txData,
                  transferData,
                  transaction: buildPendingTransaction({
                    txData,
                    currentCoin,
                    tx_hash,
                    amount: txData?.amount,
                    rewardSymbol: transferData?.rewardSymbol,
                  }),
                  walletClientId: payingWalletClientId,
                }),
              }
            : {}),
        });
        if (tx_hash) {
          if (!swapOfLostPayment.has(tx_hash)) {
            swapOfLostPayment.set(tx_hash, transferData?.exchangeHistoryId);
          }
          // The history then shows it as soon as a node knows it.
          savePendingPayment(thunkAPI, currentCoin, tx_hash);
          reportExchangeHistory({from_tx_hash: tx_hash});
        }
        reportSent(txData, '');
        thunkAPI.dispatch(setCurrentTransferData({isAnswerLost: true}));
      }
      if (isEVMChain(txData?.currentCoin?.chain_name)) {
        if (e?.userTitle && !maybeSent) {
          // A refusal before signing: nothing was sent, nothing to record.
          showToast({
            type: 'errorToast',
            title: e.userTitle,
            message: e.message,
          });
          return;
        }
        // A payment that may have been sent is still recorded below, so a
        // second try of the same payment is warned about.
        const isAlreadySent =
          e?.message === 'could not coalesce error' ||
          e?.message?.includes('nonce too low');
        if (!maybeSent && isAlreadySent) {
          showToast({
            type: 'errorToast',
            title: 'Already sent',
            message: 'please check transaction explorer',
          });
        } else if (!maybeSent) {
          showToast({
            type: 'errorToast',
            title: 'Transaction failed',
            message: e?.message,
          });
        }
        const flPayload = {
          fromAddress: txData?.currentCoin?.address || txData?.from,
          amount: txData?.amount,
          toAddress: txData?.to,
          timestamp: new Date().toISOString(),
        };
        const contractAddress =
          txData?.contractAddress || txData?.currentCoin?.contractAddress;
        if (contractAddress) {
          flPayload.contractAddress = contractAddress;
        }
        if (txData?.calls) {
          flPayload.calls = txData?.calls;
        }
        if (txData?.currentCoin?.chain_name) {
          flPayload.chain_name = txData?.currentCoin?.chain_name;
        }
        if (txData?.currentCoin?.symbol) {
          flPayload.symbol = txData?.currentCoin?.symbol;
        }
        thunkAPI.dispatch(setFailedTransaction(flPayload));

        return;
      }
      if (maybeSent) {
        return;
      }
      if (e?.message?.includes('transaction underpriced')) {
        showToast({
          type: 'errorToast',
          title: 'Transaction fees is low.',
          message: 'Please add a custom transaction fees',
        });
        return;
      }
      if (e?.message === 'polkadot_receiver_should_1_dot') {
        showToast({
          type: 'errorToast',
          title: 'Polkadot warning',
          message: POLKADOT_RECEIVER_MESSAGE,
        });
        return;
      }
      // Hedera refuses before signing with a message written for the user
      // (account not active yet, or the ledger account is bound to another
      // key); show it instead of the generic toast.
      if (HEDERA_USER_MESSAGES.includes(e?.message)) {
        showToast({
          type: 'errorToast',
          title: 'Hedera',
          message: e.message,
        });
        return;
      }
      // Every Solana RPC refused the transaction in its preflight check, so
      // nothing was forwarded; show the network's reason.
      if (e?.message?.startsWith(SOLANA_PREFLIGHT_REJECTED_PREFIX)) {
        showToast({
          type: 'errorToast',
          title: 'Transaction not sent',
          message: `${e.message.replace(/\.$/, '')}. No funds were sent.`,
        });
        return;
      }
      // A refusal the chain code wrote for the user (for example an XRP
      // destination tag that is not a number): nothing was signed or sent.
      if (e?.userTitle) {
        showToast({
          type: 'errorToast',
          title: e.userTitle,
          message: e.message,
        });
        return;
      }
      showToast({
        type: 'errorToast',
        title: 'Something Went wrong',
        autoHide: true,
      });
    }
  },
);

export const sendPendingTransactions = createAsyncThunk(
  'wallets/sendPendingTransactions',
  async (payload, thunkAPI) => {
    let toastId;
    let currentCoin;
    const isFromUpdateScreen = payload?.isFromUpdateScreen;
    try {
      //const {walletName, phrase} = walletData;
      const currentState = thunkAPI.getState();
      isFromUpdateScreen
        ? thunkAPI.dispatch(setUpdateTransactionSubmitting(true))
        : thunkAPI.dispatch(setPendingTransferSubmitting(true));
      const navigation = payload?.navigation;
      const router = payload?.router;
      currentCoin = selectCurrentCoin(currentState);
      const currentWallet = selectCurrentWallet(currentState);
      const nativeCoin = await getNativeCoin(
        currentState,
        currentCoin,
        currentWallet,
      );
      if (!nativeCoin) {
        // Thrown, not returned: the catch ends the loading and tells the user.
        throw new Error(NETWORK_NOT_AVAILABLE_MESSAGE);
      }

      const res = payload?.isCancelTransaction
        ? await nativeCoin?.cancelTransaction(payload)
        : await nativeCoin?.accelerateTransaction(payload);
      let confirmTransaction;

      if (res) {
        if (navigation) {
          navigation.popTo('Sidebar', {
            screen: 'Home',
          });
        } else if (router) {
          router.replace('/home');
        }
        isFromUpdateScreen
          ? thunkAPI.dispatch(setUpdateTransactionSubmitting(false))
          : thunkAPI.dispatch(setPendingTransferSubmitting(false));

        const tx_hash = getHashString(res, currentCoin?.chain_name);
        const pendingTransaction = {
          to: payload?.to,
          from: payload?.from || currentCoin?.address,
          status: 'PENDING',
          date: new Date().toISOString(),
          link: tx_hash,
          url: getExplorerTxUrl(currentCoin?.chain_name, tx_hash),
          currentCoin: currentCoin,
        };

        toastId = showToast({
          type: 'progressToast',
          title: 'Updated Transaction In-progress',
          message:
            'Your Updated transaction submitted successfully. Once the transaction completed you will be notified.',
          autoHide: false,
          props: {
            onViewTransaction: () => {
              MainNavigation.navigate({
                name: 'TransactionDetails',
                params: {transaction: pendingTransaction},
              });
            },
          },
        });
        if (!isFromUpdateScreen) {
          savePendingPayment(thunkAPI, currentCoin, tx_hash);
        }
        confirmTransaction = await waitForSent(() =>
          nativeCoin.waitForConfirmation({
            transaction: res,
            interval: 5000,
            retries: 15,
          }),
        );
        if (confirmTransaction === 'pending') {
          showToast({
            type: 'warningToast',
            title: 'Transaction pending',
            message: 'Transaction take too long. Please check again later',
            toastId,
          });
        } else if (confirmTransaction?.status === 'failed') {
          showToast({
            type: 'errorToast',
            title: 'Transaction Failed',
            message:
              confirmTransaction.message ??
              'Your transaction failed on the network. Please try again.',
            toastId,
          });
        } else if (confirmTransaction) {
          if (payload?.pendingTxHash) {
            thunkAPI.dispatch(
              removePendingTransactions({
                key: createPendingTransactionKey({
                  chain_name: currentCoin?.chain_name,
                  symbol: currentCoin?.symbol,
                  address: currentCoin?.address,
                }),
                value: payload?.pendingTxHash,
              }),
            );
          }
          showToast({
            type: 'successToast',
            title: 'Transaction Successful',
            message: 'Your transaction completed successfully',
            toastId,
            props: {
              onViewTransaction: () => {
                MainNavigation.navigate({
                  name: 'TransactionDetails',
                  params: {
                    transaction: {...pendingTransaction, status: 'SUCCESS'},
                  },
                });
              },
            },
          });
        }
        refreshCoinData(thunkAPI, null);
      } else {
        isFromUpdateScreen
          ? thunkAPI.dispatch(setUpdateTransactionSubmitting(false))
          : thunkAPI.dispatch(setPendingTransferSubmitting(false));
        console.error('Something went wrong in');
        showToast({
          type: 'errorToast',
          title: 'Something Went wrong',
          autoHide: true,
          toastId,
        });
      }
    } catch (e) {
      captureError(e, {
        tags: {
          area: 'send.pending',
          op: payload?.isCancelTransaction ? 'cancel' : 'accelerate',
        },
      });
      isFromUpdateScreen
        ? thunkAPI.dispatch(setUpdateTransactionSubmitting(false))
        : thunkAPI.dispatch(setPendingTransferSubmitting(false));
      // A replacement that may have been sent, or one refused before it was
      // signed (a fee above the one shown), says so; anything else shows the
      // node's reason.
      if (isMaybeSent(e) || e?.userTitle) {
        showToast({
          type: 'errorToast',
          title: isMaybeSent(e) ? MAYBE_SENT_TITLE : e.userTitle,
          message: isMaybeSent(e) ? MAYBE_SENT_MESSAGE : e.message,
        });
        if (isMaybeSent(e) && e.txHash && !isFromUpdateScreen) {
          savePendingPayment(thunkAPI, currentCoin, e.txHash);
        }
        return;
      }
      showToast({
        type: 'errorToast',
        title: payload?.isCancelTransaction
          ? 'Cancel failed'
          : 'Speed up failed',
        message: e?.message,
        autoHide: true,
      });
    }
  },
);

// Then, create the slice
// Create a slice for the wallets state

const initialState = {
  allWallets: [],
  currentWalletClientId: null,
  // Address (lowercase) -> true once the chain showed its batch delegation
  // gone; checkBatchDelegation never checks it again.
  batchDelegationCleared: {},
  pendingTransactions: {},
  // Ids of wallets the user deleted (the newest 50): a wallet whose keys are
  // still in the vault after a delete is never rebuilt from it
  // (security/vaultOnlyWallets).
  deletedWalletIds: [],
  masterClientId: null,
  failedTransaction: null,
  // In-flight "refresh all wallets" progress (Wallets screen). UI state, not
  // data: walletsPersistTransform in src/redux/store.js resets both on
  // rehydrate so a quit mid-refresh can't leave the button stuck.
  isRefreshingAllWallets: false,
  refreshingWalletClientId: null,
  // clientId -> requestId of the latest in-flight refreshCoins for that
  // wallet. Two refreshes of one wallet can overlap (pull-to-refresh on Home
  // while refreshAllWalletsCoins is on the same wallet); only the latest may
  // write its coins. Transient: walletsPersistTransform resets it on rehydrate.
  refreshCoinsRequestIds: {},
  // The app is locked and dropped every key from memory (web). Transient, as
  // above.
  areKeysCleared: false,
  // Goes up each time a currency change drops the rates of every wallet.
  ratesDroppedCount: 0,
};

export const refreshAllWalletsCoins = createAsyncThunk(
  'wallets/refreshAllWalletsCoins',
  async (_, thunkAPI) => {
    const clientIds = selectVisibleWallets(thunkAPI.getState()).map(
      wallet => wallet.clientId,
    );
    const ratesDropped = () => thunkAPI.getState().wallets.ratesDroppedCount;
    let failed;
    let droppedBefore;
    try {
      // Sequential on purpose: each wallet's coins already fan out in
      // parallel inside refreshCoins, so running wallets back-to-back keeps
      // the RPC load bounded to one wallet at a time. Each wallet is written
      // to the store as soon as it finishes (refreshCoins.fulfilled).
      // Once more when the currency changed meanwhile, also when it is back at
      // the first one: that dropped the rates of the wallets already done.
      do {
        failed = 0;
        droppedBefore = ratesDropped();
        for (const clientId of clientIds) {
          // Re-read at its turn: an earlier wallet's refresh takes a while,
          // and the user may have deleted/hidden this one or toggled its coins
          // in the meantime. Passing a stale object would write those coins
          // back.
          const wallet = selectVisibleWallets(thunkAPI.getState()).find(
            item => item.clientId === clientId,
          );
          if (!wallet) {
            continue;
          }
          thunkAPI.dispatch(setRefreshingWalletClientId(wallet.clientId));
          try {
            await thunkAPI
              .dispatch(refreshCoins({walletClientId: wallet.clientId}))
              .unwrap()
              .then(({coinData}) => {
                if (coinData.some(coin => coin?.isBalanceUnread)) {
                  failed += 1;
                }
              });
          } catch (e) {
            // refreshCoins already logged and breadcrumbed the failure.
            failed += 1;
          }
        }
      } while (droppedBefore !== ratesDropped());
    } finally {
      thunkAPI.dispatch(setRefreshingWalletClientId(null));
    }
    // Counts only: no wallet names and no balances.
    logger.info('wallets.refresh_all', {total: clientIds.length, failed});
    return {total: clientIds.length, failed};
  },
  {
    // Ignore taps while a run is in flight (double-tap / re-entry guard).
    condition: (_, {getState}) => !selectIsRefreshingAllWallets(getState()),
  },
);

export const createIfNotExistsMasterClientId = createAsyncThunk(
  'wallets/createIfNotExistsMasterClientId',
  async (_, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const masterClientId = getMasterClientId(currentState);
    if (!masterClientId) {
      const clientId = v4();
      thunkAPI.dispatch(setMasterClientId(clientId));
    }
  },
);

export const addEVMAndTronDeriveAddresses = createAsyncThunk(
  'wallets/addEVMAndTronDeriveAddresses',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    let toastId;
    let currentWalletClientId;
    let previousSwitchValue;
    try {
      dispatch(setIsAddMoreAddressPopupHidden(true));
      const currentState = thunkAPI.getState();
      currentWalletClientId =
        payload?.clientId ?? selectCurrentWalletClientId(currentState);
      const wallet = payload?.wallet || selectCurrentWallet(currentState);
      if (!canDeriveAddresses(wallet)) {
        // Nothing to derive from: the derive workers would get `undefined`
        // for the phrase and throw (DOKWALLET-WALLET-WEB-1R).
        showToast({
          type: 'errorToast',
          title: 'Not available for this wallet',
          message:
            'Extra addresses can only be added to wallets created from a recovery phrase.',
          autoHide: true,
        });
        return thunkAPI.rejectWithValue('no_phrase');
      }
      previousSwitchValue = Boolean(
        selectAllWallets(currentState)?.find(
          item => item?.clientId === currentWalletClientId,
        )?.isEVMAddressesAdded,
      );
      dispatch(
        updateIsEVMAddressesAdded({
          clientId: currentWalletClientId,
          value: true,
        }),
      );
      toastId = showToast({
        type: 'progressToast',
        title: `Adding to the ${wallet.walletName}`,
        message:
          'New addresses for EVM, SOL and TRX are being added to the wallets.',
        autoHide: false,
      });
      const evmAddresses = await addDeriveAddresses('ethereum', wallet.phrase);
      const tronAddresses = await addDeriveAddresses('tron', wallet.phrase);
      const solanaAddresses = await addDeriveAddresses('solana', wallet.phrase);
      const isStillOn = findWalletByClientId(
        thunkAPI.getState().wallets,
        currentWalletClientId,
      )?.isEVMAddressesAdded;
      showToast({
        type: isStillOn ? 'successToast' : 'warningToast',
        title: isStillOn ? 'Success' : 'Addresses not added',
        message: isStillOn
          ? 'EVM, SOL and TRX addresses have been added'
          : 'You switched the extra addresses off again.',
        autoHide: true,
        toastId,
      });
      return {
        currentWalletClientId,
        evmDeriveAddresses: evmAddresses?.deriveAddresses || null,
        tronDeriveAddresses: tronAddresses?.deriveAddresses || null,
        solanaDeriveAddresses: solanaAddresses?.deriveAddresses || null,
      };
    } catch (e) {
      // Nothing was added: put the switch back the way it was. Guarded,
      // because the reducer throws for a wallet that has gone and that must
      // not swallow the error toast.
      if (previousSwitchValue !== undefined) {
        try {
          dispatch(
            updateIsEVMAddressesAdded({
              clientId: currentWalletClientId,
              value: previousSwitchValue,
            }),
          );
        } catch (restoreError) {
          console.error('Error restoring isEVMAddressesAdded', restoreError);
        }
      }
      showToast({
        type: 'errorToast',
        title: 'Something Went wrong',
        autoHide: true,
        toastId,
      });
      return thunkAPI.rejectWithValue('Something went wrong');
    }
  },
);

// The coins of the wallet go back to its first address. Balances and history
// of the other addresses are not shown any more, so the user is told that
// nothing is lost.
export const switchOffExtraAddresses =
  ({clientId}) =>
  dispatch => {
    dispatch(removeEVMDeriveAddresses({clientId}));
    showToast({
      type: 'successToast',
      title: 'Extra addresses are off',
      message:
        'Coins on them are not lost. Switch them on again to see and use them.',
    });
    dispatch(refreshCoins({walletClientId: clientId}));
  };

export const add50AddressesOnCurrentCoin = createAsyncThunk(
  'wallets/add50AddressesOnCurrentCoin',
  async (payload, thunkAPI) => {
    const dispatch = thunkAPI.dispatch;
    let toastId;
    try {
      dispatch(setIsAdding50MoreAddresses(true));
      const currentState = thunkAPI.getState();
      const currentWalletClientId =
        payload?.clientId ?? selectCurrentWalletClientId(currentState);
      const wallet = payload?.wallet || selectCurrentWallet(currentState);
      const currentCoin =
        payload?.currentCoin ?? selectCurrentCoin(currentState);

      toastId = showToast({
        type: 'progressToast',
        title: `Adding 50 more addresses to the ${wallet.walletName}`,
        message: `New addresses for ${currentCoin?.chain_symbol} are being added to the wallets.`,
        autoHide: false,
      });
      const allDeriveAddress = Array.isArray(currentCoin?.deriveAddresses)
        ? currentCoin?.deriveAddresses
        : [];
      const chainName = isEVMChain(currentCoin?.chain_name)
        ? 'ethereum'
        : currentCoin?.chain_name;
      if (!isDeriveAddressSupportChain(chainName)) {
        throw new Error('Unsupported chain');
      }
      const deriveIndices = allDeriveAddress.map(item =>
        getIndexFromDerivePath(item.derivePath, chainName),
      );
      const largestIndex = getLargestNumber(deriveIndices);
      const addresses = await addDeriveAddresses(
        chainName,
        wallet.phrase,
        largestIndex,
      );
      showToast({
        type: 'successToast',
        title: 'Success',
        message: `${currentCoin?.chain_symbol} addresses have been added`,
        autoHide: true,
        toastId,
      });
      dispatch(setIsAdding50MoreAddresses(false));
      return {
        currentWalletClientId,
        chain_name: chainName,
        deriveAddresses: addresses?.deriveAddresses || null,
      };
    } catch (e) {
      dispatch(setIsAdding50MoreAddresses(false));
      console.error('error in add 50 more address', e);
      showToast({
        type: 'errorToast',
        title: 'Something Went wrong',
        autoHide: true,
        toastId,
      });
      return thunkAPI.rejectWithValue('Something went wrong');
    }
  },
);

export const addCustomDeriveAddress = createAsyncThunk(
  'wallets/addCustomDeriveAddress',
  async (payload, thunkAPI) => {
    let toastId;
    try {
      const currentState = thunkAPI.getState();
      const currentWalletClientId =
        payload?.clientId ?? selectCurrentWalletClientId(currentState);

      const wallet = payload?.wallet || selectCurrentWallet(currentState);
      const derivePath = payload?.derivePath;
      const chain_name =
        payload?.chain_name || selectCurrentCoin(currentState)?.chain_name;
      const currentDeriveAddresses =
        selectCurrentCoin(currentState)?.deriveAddresses;
      // Cap counts only user-created custom derivations — automatic
      // gap-limit discovery can legitimately grow the full list past 100.
      const customDeriveAddressCount = Array.isArray(currentDeriveAddresses)
        ? currentDeriveAddresses.filter(item => item?.isCustom).length
        : 0;
      if (isBitcoinChain(chain_name) && customDeriveAddressCount >= 100) {
        showToast({
          type: 'errorToast',
          title: 'Limit reached',
          message: 'You can only create up to 100 accounts',
          autoHide: true,
        });
        return thunkAPI.rejectWithValue('Address limit reached');
      }
      toastId = showToast({
        type: 'progressToast',
        title: `Adding to the ${wallet.walletName}`,
        message: 'New account is adding',
        autoHide: false,
      });
      const accountData = await addCustomDeriveAddressToWallet(
        chain_name,
        wallet.phrase,
        derivePath,
      );
      if (accountData?.account) {
        const coins = (
          findWalletByClientId(
            thunkAPI.getState().wallets,
            currentWalletClientId,
          )?.coins || []
        ).filter(coin => isCoinOfAccountChain(coin, chain_name));
        const isInList =
          coins.length > 0 &&
          coins.every(coin => hasAccount(coin, accountData.account));
        showToast({
          type: isInList ? 'warningToast' : 'successToast',
          title: isInList ? 'Already in your list' : 'Success',
          message: isInList
            ? 'This address was added before.'
            : 'New account successfully added',
          autoHide: true,
          toastId,
        });
        return {
          currentWalletClientId,
          chain_name,
          account: accountData?.account || {},
        };
      } else {
        throw new Error('no account data found');
      }
    } catch (e) {
      showToast({
        type: 'errorToast',
        title: 'Something Went wrong',
        autoHide: true,
        toastId,
      });
      return thunkAPI.rejectWithValue('Something went wrong');
    }
  },
);

export const searchCoinFromCurrency = createAsyncThunk(
  'wallets/searchCoinFromCurrency',
  async (refreshData, thunkAPI) => {
    const currentState = thunkAPI.getState();
    const dispatch = thunkAPI.dispatch;
    const currency = refreshData.currency?.toLowerCase();
    const allCoins = selectUserCoins(currentState);
    const foundCoin = allCoins?.find(item => {
      const oldPatter = `${item?.chain_symbol}:${item?.symbol}`?.toLowerCase();
      const pattern = `${item?.chain_name}:${item?.symbol}`?.toLowerCase();
      return currency === oldPatter || currency === pattern;
    });
    if (!foundCoin) {
      showToast({
        type: 'errorToast',
        title: 'Currency not found',
        message: 'Currency not found in the selected wallet',
      });
      throw new Error('currency not found in the selected wallet');
    }
    dispatch(setCurrentCoin(foundCoin?._id));
    dispatch(refreshCurrentCoin({currentCoin: foundCoin}));
  },
);

/**
 * The hidden wallet other than `exceptClientId` that `code` opens. After too
 * many wrong codes nothing is looked up for some minutes (`isLimited`), whether
 * a hidden wallet exists or not.
 */
export const findHiddenWalletByCode = async (state, code, exceptClientId) => {
  const normalizedCode = normalizeSecretCode(code);
  if (hasTooManyWrongCodes(normalizedCode)) {
    return {matched: false, clientId: null, walletName: null, isLimited: true};
  }
  const allWallets = selectAllWallets(state) || [];
  for (let index = 0; index < allWallets.length; index++) {
    const hideSettings = allWallets[index]?.hideSettings;
    if (!hideSettings || allWallets[index].clientId === exceptClientId) {
      continue;
    }
    const matched = await verifySecretCode(
      code,
      hideSettings.secretCodeSalt,
      hideSettings.secretCodeIterations,
      hideSettings.secretCodeHash,
    );
    if (matched) {
      return {
        matched: true,
        clientId: allWallets[index].clientId,
        walletName: allWallets[index].walletName,
      };
    }
  }
  noteWrongCode(normalizedCode);
  return {matched: false, clientId: null, walletName: null};
};

/** Why `code` cannot hide the wallet `clientId`, or null. */
export const findSecretCodeProblem = async (state, code, clientId) => {
  const {matched, isLimited} = await findHiddenWalletByCode(
    state,
    code,
    clientId,
  );
  if (isLimited) {
    return 'Too many tries. Try again in a few minutes.';
  }
  return matched ? 'This code is already used by another hidden wallet' : null;
};

export const walletsSlice = createSlice({
  name: 'wallets',
  initialState,
  reducers: {
    markBatchDelegationCleared: (state, {payload}) => {
      state.batchDelegationCleared = {
        ...state.batchDelegationCleared,
        [payload]: true,
      };
    },
    setRefreshingWalletClientId: (state, {payload}) => {
      state.refreshingWalletClientId = payload ?? null;
    },
    setWalletChainExistingCoin: (state, action) => {
      const {clientId, chainWallets} = action.payload;
      const wallet = getWalletByClientId(state, clientId);
      if (wallet) {
        wallet.chain_existing_coin = chainWallets
          ? Object.fromEntries(
              Object.entries(chainWallets).map(([chain, entry]) => [
                chain,
                toChainExistingEntry(entry),
              ]),
            )
          : chainWallets;
      }
    },
    setCoinsInCurrentWallet: (state, action) => {
      // get the current wallet
      const currentWallet = getCurrentWallet(state);
      if (Array.isArray(action?.payload)) {
        currentWallet.coins = action?.payload;
        currentWallet.chain_existing_coin = extractChainExistingCoins(
          currentWallet.chain_existing_coin,
          action?.payload,
        );
      }
    },
    setWalletPosition: (state, {payload}) => {
      const clientId = payload?.clientId;
      const isMoveUp = payload?.isMoveUp;
      const previousAllWallets = state.allWallets;
      if (previousAllWallets.length === 1) {
        console.warn('Can not move because it have only 1 item');
        return;
      }
      const index = previousAllWallets.findIndex(
        item => item?.clientId === clientId,
      );
      if (index === -1) {
        console.warn('invalid clientId', clientId);
        return;
      }
      const updateArr = moveItem(
        previousAllWallets,
        index,
        isMoveUp ? index - 1 : index + 1,
      );
      if (updateArr) {
        state.allWallets = updateArr;
      }
    },
    // Takes only the order: the wallets themselves stay as they are stored.
    rearrangeWallet: (state, {payload}) => {
      const ids = Array.isArray(payload?.allWallets)
        ? payload.allWallets.map(wallet => wallet?.clientId)
        : [];
      const newWallets = [...new Set(ids)]
        .map(clientId => findWalletByClientId(state, clientId))
        .filter(Boolean);
      if (
        ids.length !== state.allWallets.length ||
        newWallets.length !== ids.length
      ) {
        console.warn('rearrangeWallet: rejected malformed wallet order');
        return;
      }
      state.allWallets = newWallets;
    },
    // clientId lets this mark a wallet other than the active one as backed up
    // (e.g. confirming a backup from that wallet's Edit screen) - defaults to
    // the active wallet when omitted.
    setBackedUp: (state, {payload}) => {
      const wallet = payload?.clientId
        ? getWalletByClientId(state, payload.clientId)
        : getCurrentWallet(state);
      wallet.isBackedup = true;
    },
    setCurrentCoin: (state, action) => {
      const currentWallet = getCurrentWallet(state);
      const id = action.payload;
      const findCoin = currentWallet.coins.find(item => item?._id === id);
      if (!findCoin) {
        const e = Error('Coin id does not exist');
        console.error(e.stack);
        throw e;
      }
      currentWallet.selectedCoin = id;
    },
    setRepairedAddresses: (state, {payload}) => {
      payload.forEach(({clientId, accounts, records}) => {
        const wallet = findAnsweredWallet(state, clientId);
        if (!wallet) {
          return;
        }
        const accountById = byCoinId(accounts);
        wallet.coins.forEach((coin, index) => {
          const {replaces, knownAddresses, ...account} =
            accountById.get(coin?._id) || {};
          if (
            !replaces ||
            replaces !== coin.address ||
            knownAddresses !== coin.deriveAddresses?.length
          ) {
            return;
          }
          wallet.coins[index] =
            account.address === replaces
              ? {...coin, ...account}
              : {
                  ...stripCoinKeyMaterial(coin),
                  ...NOTHING_LOADED,
                  UTXOs: [],
                  recentTransaction: null,
                  isLegacyScanDone: false,
                  ...account,
                };
        });
        Object.entries(records).forEach(([chain_name, record]) => {
          wallet.chain_existing_coin[chain_name] = toChainExistingEntry(record);
        });
      });
    },
    repairKnownBadContracts: state => {
      repairWalletsContracts(state.allWallets);
    },
    updateContractAddress: (state, action) => {
      const payload = action?.payload;
      const chain_name = payload?.chain_name;
      const symbol = payload?.symbol;
      const tempContractAddress = payload?.contractAddress;
      if (chain_name && symbol && tempContractAddress) {
        const currentWallet = getCurrentWallet(state);
        currentWallet.coins = currentWallet.coins.map(item => {
          if (item?.chain_name === chain_name && item?.symbol === symbol) {
            return {
              ...item,
              contractAddress: tempContractAddress,
            };
          }
          return item;
        });
      }
    },
    resetWallet: () => initialState,
    // Merge vault secrets back onto the in-memory wallets after unlock. Pure
    // merge (walletSecrets.js): memory wins, holes are filled, `undefined` is
    // never written. Wallets absent from the payload are left untouched.
    hydrateWalletSecrets: (state, {payload}) => {
      state.allWallets = hydrateAllWalletsSecrets(
        current(state).allWallets,
        payload,
      );
      state.areKeysCleared = false;
    },
    // Zeroise-on-lock: drop every secret from the in-memory wallets (the vault
    // keeps them at rest). Inverse of hydrateWalletSecrets.
    clearWalletSecrets: state => {
      state.allWallets = stripAllWalletsSecrets(current(state).allWallets);
      state.areKeysCleared = true;
    },
    updateWalletName: (state, action) => {
      const clientId = action?.payload?.clientId;
      const updateWalletName = action?.payload?.walletName?.trim?.();
      const updateWallet = getWalletByClientId(state, clientId);
      if (!updateWallet) {
        throw new Error('cannot update name because invalid clientId');
      }
      if (!updateWalletName) {
        console.warn('updateWalletName: rejected empty wallet name');
        return;
      }
      // A wallet that hid itself again is changed only after it is revealed
      // with its code (as deleteWallet).
      if (updateWallet.hideSettings?.isHidden) {
        console.warn('updateWalletName: refused for a hidden wallet');
        return;
      }
      updateWallet.walletName = updateWalletName;
    },
    setCurrentWalletClientId: (state, action) => {
      const clientId = action.payload;
      if (!findWalletByClientId(state, clientId)) {
        throw new Error(
          `setCurrentWalletClientId: missing or invalid action payload: ${clientId}`,
        );
      }
      state.allWallets.forEach(wallet => {
        if (
          wallet?.clientId !== clientId &&
          wallet?.hideSettings &&
          !wallet.hideSettings.isHidden &&
          wallet.hideSettings.relockOption !== RELOCK_OPTIONS.MANUAL
        ) {
          wallet.hideSettings.isHidden = true;
        }
      });
      state.currentWalletClientId = clientId;
    },
    deleteWallet: (state, action) => {
      const clientId = action?.payload;
      const allWallets = state.allWallets;
      if (allWallets?.length === 1) {
        throw new Error('cannot deleted because there is only 1 wallet');
      }
      if (clientId === state.currentWalletClientId) {
        throw new Error('cannot deleted because it is selected wallet');
      }
      const wallet = findWalletByClientId(state, clientId);
      if (!wallet) {
        throw new Error('wallet not available');
      }
      // A hidden wallet must be revealed with its secret code first.
      if (wallet.hideSettings?.isHidden) {
        throw new Error('cannot delete a hidden wallet');
      }
      if (isLastPublicWallet(allWallets, clientId)) {
        throw new Error(
          'cannot delete the only wallet with keys that is not hidden',
        );
      }
      state.allWallets = allWallets.filter(item => item?.clientId !== clientId);
      state.deletedWalletIds = rememberDeletedWalletId(
        state.deletedWalletIds,
        clientId,
      );
    },
    deleteCoin: (state, action) => {
      const coinId = action?.payload;
      if (!coinId) {
        throw new Error('Id is not found ');
      }
      const currentWallet = getCurrentWallet(state);
      const allCoins = Array.isArray(currentWallet.coins)
        ? [...currentWallet.coins]
        : [];
      currentWallet.coins = allCoins.filter(item => item?._id !== coinId);
    },
    // (sessions, walletClientId): the wallet the user approved the site with.
    // Another one can be open by the time the site has answered. When it is
    // gone, nothing is saved, and the session is disconnected as unknown.
    setWalletConnect: {
      prepare: (payload, walletClientId) => ({payload, meta: {walletClientId}}),
      reducer(state, {payload, meta}) {
        const wallet = findApprovingWallet(state, meta?.walletClientId);
        if (wallet) {
          wallet.session = {...wallet.session, ...payload};
        }
      },
    },
    setWalletConnectWalletData: {
      prepare: (payload, walletClientId) => ({payload, meta: {walletClientId}}),
      reducer(state, {payload, meta}) {
        const wallet = findApprovingWallet(state, meta?.walletClientId);
        if (wallet) {
          wallet.walletData = {...wallet.walletData, ...payload};
        }
      },
    },
    // Clears what versions with the NFT screens saved.
    resetNfts(state) {
      const allWallet = state.allWallets;
      state.allWallets = allWallet.map(item => ({
        ...item,
        nft: {},
        selectedNftChain: 'Ethereum',
        selectedNft: null,
      }));
    },
    // The session can belong to any wallet, not only the one that is open
    // (a dApp disconnects, or a session expires, while another wallet is
    // selected), so every wallet that holds it drops it.
    removeWalletConnectSession(state, {payload}) {
      const holds = (map, key) =>
        !!map && Object.prototype.hasOwnProperty.call(map, key);
      (state.allWallets || []).forEach(wallet => {
        if (holds(wallet?.session, payload)) {
          const tempSession = {...wallet.session};
          delete tempSession[payload];
          wallet.session = tempSession;
        }
        if (holds(wallet?.walletData, payload)) {
          const tempWalletData = {...wallet.walletData};
          delete tempWalletData[payload];
          wallet.walletData = tempWalletData;
        }
      });
    },
    removeAllWalletConnectSession(state) {
      const currentWallet = getCurrentWallet(state);
      currentWallet.session = {};
      currentWallet.walletData = {};
    },
    setIsAddMoreAddressPopupHidden(state, {payload}) {
      const currentWallet = getCurrentWallet(state);
      currentWallet.isAddMoreAddressPopupHidden = payload;
    },
    setIsAdding50MoreAddresses(state, {payload}) {
      const currentWallet = getCurrentWallet(state);
      currentWallet.isAdding50MoreAddresses = payload;
    },
    resetIsAdding50MoreAddresses(state) {
      const allWallets = state.allWallets;
      state.allWallets = allWallets.map(item => ({
        ...item,
        isAdding50MoreAddresses: false,
      }));
    },
    setSelectedDeriveAddress(state, {payload}) {
      if (!payload?.chain_name) {
        console.warn('chain_name is required');
        return;
      }
      if (!payload?.address) {
        console.warn('address is required');
        return;
      }
      const {chain_name, address} = payload;
      const currentWallet = getCurrentWallet(state);
      currentWallet.coins = currentWallet?.coins.map(item => {
        const allDeriveAddresses = Array.isArray(item?.deriveAddresses)
          ? item?.deriveAddresses
          : [];
        const isFoundWallet = allDeriveAddresses.find(
          subItem => subItem?.address === address,
        );
        if (item?.chain_name === chain_name && isFoundWallet) {
          let privateKey = isFoundWallet?.privateKey;
          if (!privateKey) {
            // Watch-only (xpub-derived) entry: self-heal by deriving its key
            // from the account xprv, otherwise the coin loses its privateKey
            // and gets re-created (resetting the selection) on next refresh.
            privateKey = derivePrivateKeyForPath({
              chain_name,
              extendedPrivateKey: item?.extendedPrivateKey,
              derivePath: isFoundWallet?.derivePath,
            });
          }
          const healedDeriveAddresses =
            privateKey && !isFoundWallet?.privateKey
              ? allDeriveAddresses.map(subItem =>
                  subItem?.address === address
                    ? {...subItem, privateKey}
                    : subItem,
                )
              : item?.deriveAddresses;
          return {
            ...item,
            deriveAddresses: healedDeriveAddresses,
            address: isFoundWallet?.address,
            privateKey: privateKey || undefined,
            // A Bitcoin coin shows all its addresses together.
            ...(item.address !== address &&
              !isBitcoinChain(chain_name) &&
              NOTHING_LOADED),
          };
        }
        return item;
      });
    },
    updateCurrentCoin(state, {payload}) {
      const currentWallet = getCurrentWallet(state);
      const selectedCoinId = currentWallet?.selectedCoin;
      currentWallet.coins = currentWallet?.coins.map(item => {
        if (item?._id === selectedCoinId) {
          return {
            ...item,
            ...payload,
          };
        }
        return item;
      });
    },
    deleteDeriveAddressInCurrentCoin(state, {payload}) {
      if (!payload?.address) {
        console.warn('address payload is required for delete derive address');
        return;
      }
      const currentWallet = getCurrentWallet(state);
      const selectedCoinId = currentWallet?.selectedCoin;
      const selectedCoin = currentWallet?.coins.find(
        item => item?._id === selectedCoinId,
      );
      if (!selectedCoin) {
        console.warn('No selected coin found');
        return;
      }
      const chain_name = selectedCoin?.chain_name;
      if (!chain_name) {
        console.warn('No chain_name found for selected coin');
        return;
      }
      const deriveAddresses = Array.isArray(selectedCoin?.deriveAddresses)
        ? selectedCoin?.deriveAddresses
        : [];
      if (deriveAddresses?.length === 1) {
        console.warn("you can't delete because there is only 1 address");
        return;
      }
      const updateDeriveAddress = deriveAddresses?.filter(
        item => item?.address !== payload?.address,
      );
      if (updateDeriveAddress.length === deriveAddresses.length) {
        console.warn('derive address for delete not found');
        return;
      }
      // Delete the derive address from every coin on the same chain so siblings
      // (e.g. the native coin and its tokens) stay in sync.
      currentWallet.coins.forEach(coin => {
        if (coin?.chain_name !== chain_name) {
          return;
        }
        if (!Array.isArray(coin?.deriveAddresses)) {
          return;
        }
        coin.deriveAddresses = coin.deriveAddresses.filter(
          // Defense in depth: never delete the coin's active address.
          item =>
            item?.address !== payload?.address ||
            item?.address === coin?.address,
        );
      });
    },
    deleteMultipleDeriveAddressesInCurrentCoin(state, {payload}) {
      const addresses = Array.isArray(payload?.addresses)
        ? payload.addresses
        : [];
      if (!addresses.length) {
        console.warn(
          'addresses payload is required for delete derive addresses',
        );
        return;
      }
      const currentWallet = getCurrentWallet(state);
      const selectedCoinId = currentWallet?.selectedCoin;
      const selectedCoin = currentWallet?.coins.find(
        item => item?._id === selectedCoinId,
      );
      if (!selectedCoin) {
        console.warn('No selected coin found');
        return;
      }
      const chain_name = selectedCoin?.chain_name;
      if (!chain_name) {
        console.warn('No chain_name found for selected coin');
        return;
      }
      const deriveAddresses = Array.isArray(selectedCoin?.deriveAddresses)
        ? selectedCoin?.deriveAddresses
        : [];
      // Defense in depth: never delete the active address.
      const addressSet = new Set(
        addresses.filter(addr => addr && addr !== selectedCoin?.address),
      );
      if (!addressSet.size) {
        console.warn('No valid derive addresses to delete');
        return;
      }
      const updateDeriveAddress = deriveAddresses.filter(
        item => !addressSet.has(item?.address),
      );
      if (!updateDeriveAddress.length) {
        console.warn("you can't delete all derive addresses");
        return;
      }
      if (updateDeriveAddress.length === deriveAddresses.length) {
        console.warn('no derive addresses for delete found');
        return;
      }
      // Delete the derive addresses from every coin on the same chain so siblings
      // (e.g. the native coin and its tokens) stay in sync.
      currentWallet.coins.forEach(coin => {
        if (coin?.chain_name !== chain_name) {
          return;
        }
        if (!Array.isArray(coin?.deriveAddresses)) {
          return;
        }
        coin.deriveAddresses = coin.deriveAddresses.filter(
          // Defense in depth: never delete the coin's active address.
          item =>
            !addressSet.has(item?.address) || item?.address === coin?.address,
        );
      });
    },
    updateIsEVMAddressesAdded: (state, action) => {
      const clientId = action?.payload?.clientId;
      const value = action?.payload?.value;
      const currentWallet = getWalletByClientId(state, clientId);
      if (!currentWallet) {
        throw new Error('cannot update status because invalid clientId');
      }
      currentWallet.isEVMAddressesAdded = value;
    },
    rearrangeCurrentWalletCoins: (state, {payload}) => {
      const currentWallet = getCurrentWallet(state);
      const rearrangeCoins = payload?.rearrangeCoins;
      if (Array.isArray(rearrangeCoins)) {
        // Only the order is taken over: the list of a screen can lack coins (a
        // search) or hold older amounts.
        const places = new Map(
          rearrangeCoins.map((coin, index) => [coin?._id, index]),
        );
        const placeOf = coin => places.get(coin?._id) ?? places.size;
        currentWallet.coins = [...(currentWallet.coins ?? [])].sort(
          (first, second) => placeOf(first) - placeOf(second),
        );
      } else {
        console.log('rearrangeCoins is not valid array');
      }
    },
    sortCurrentWalletCoins: (state, {payload}) => {
      const sortOption = payload?.sortOption;
      const currentWallet = getCurrentWallet(state);
      const coins = Array.isArray(currentWallet?.coins)
        ? [...currentWallet.coins]
        : [];

      if (coins.length <= 1) {
        return;
      }

      let sortedCoins;
      switch (sortOption) {
        case 'default':
          sortedCoins = coins.sort(
            (a, b) => parseFloat(a.order || 0) - parseFloat(b.order || 0),
          );
          break;
        case 'value_desc':
          sortedCoins = coins.sort(
            (a, b) =>
              parseFloat(b.totalBalanceCourse || 0) -
              parseFloat(a.totalBalanceCourse || 0),
          );
          break;
        case 'value_asc':
          sortedCoins = coins.sort(
            (a, b) =>
              parseFloat(a.totalBalanceCourse || 0) -
              parseFloat(b.totalBalanceCourse || 0),
          );
          break;
        case 'balance_desc':
          sortedCoins = coins.sort(
            (a, b) =>
              parseFloat(b.totalBalance || 0) - parseFloat(a.totalBalance || 0),
          );
          break;
        case 'balance_asc':
          sortedCoins = coins.sort(
            (a, b) =>
              parseFloat(a.totalBalance || 0) - parseFloat(b.totalBalance || 0),
          );
          break;
        case 'name_asc':
          sortedCoins = coins.sort((a, b) =>
            (a.name || '').localeCompare(b.name || '', undefined, {
              numeric: true,
            }),
          );
          break;
        case 'name_desc':
          sortedCoins = coins.sort((a, b) =>
            (b.name || '').localeCompare(a.name || '', undefined, {
              numeric: true,
            }),
          );
          break;
        case 'symbol_asc':
          sortedCoins = coins.sort((a, b) =>
            (a.symbol || '').localeCompare(b.symbol || '', undefined, {
              numeric: true,
            }),
          );
          break;
        case 'symbol_desc':
          sortedCoins = coins.sort((a, b) =>
            (b.symbol || '').localeCompare(a.symbol || '', undefined, {
              numeric: true,
            }),
          );
          break;
        default:
          sortedCoins = coins;
      }

      currentWallet.coins = sortedCoins;
      currentWallet.coinsSortOption = sortOption;
    },
    setCurrentWalletCoinsPosition: (state, {payload}) => {
      const index = validateNumber(payload?.index);
      const isMoveUp = payload?.isMoveUp;
      const currentWallet = getCurrentWallet(state);
      const allCoins = Array.isArray(currentWallet?.coins)
        ? [...currentWallet?.coins]
        : [];
      if (allCoins.length <= 1) {
        console.warn(
          'coins can not move because it have less than or equal 1 item',
        );
        return;
      }
      if (index === null || index < 0 || index > allCoins.length - 1) {
        console.warn('invalid index');
        return;
      }
      const updateArr = moveItem(
        allCoins,
        index,
        isMoveUp ? index - 1 : index + 1,
      );
      if (updateArr) {
        currentWallet.coins = updateArr;
      }
    },
    sortWallets: (state, {payload}) => {
      const sortOption = payload?.sortOption;
      const wallets = Array.isArray(state.allWallets)
        ? [...state.allWallets]
        : [];

      if (wallets.length <= 1) {
        return;
      }

      let sortedWallets;
      switch (sortOption) {
        case 'value_desc':
          sortedWallets = wallets.sort(
            (a, b) =>
              getWalletTotalBalance(b?.coins) - getWalletTotalBalance(a?.coins),
          );
          break;
        case 'value_asc':
          sortedWallets = wallets.sort(
            (a, b) =>
              getWalletTotalBalance(a?.coins) - getWalletTotalBalance(b?.coins),
          );
          break;
        case 'name_asc':
          sortedWallets = wallets.sort((a, b) =>
            (a?.walletName || '').localeCompare(
              b?.walletName || '',
              undefined,
              {
                numeric: true,
              },
            ),
          );
          break;
        case 'name_desc':
          sortedWallets = wallets.sort((a, b) =>
            (b?.walletName || '').localeCompare(
              a?.walletName || '',
              undefined,
              {
                numeric: true,
              },
            ),
          );
          break;
        default:
          sortedWallets = wallets;
      }

      state.allWallets = sortedWallets;
    },
    togglePrivacyMode: (state, {payload}) => {
      const currentWallet = getWalletByClientId(state, payload?.clientId);
      if (currentWallet) {
        currentWallet.privacyMode = !currentWallet.privacyMode;
      } else {
        console.warn('No wallet found for privacy mode');
      }
    },
    setWalletHideSettings: (state, {payload}) => {
      const currentWallet = getWalletByClientId(state, payload?.clientId);
      if (!currentWallet) {
        throw new Error('setWalletHideSettings: wallet not found');
      }
      const {
        secretCodeSalt,
        secretCodeHash,
        secretCodeIterations,
        relockOption,
        hideNotification,
        deleteScheduleNotification,
      } = payload || {};
      if (!secretCodeSalt || !secretCodeHash) {
        throw new Error('setWalletHideSettings: missing secret code hash/salt');
      }
      // A wallet that hid itself again keeps its settings until it is
      // revealed with its code.
      if (currentWallet.hideSettings?.isHidden) {
        console.warn('setWalletHideSettings: refused for a hidden wallet');
        return;
      }
      currentWallet.hideSettings = {
        isHidden: true,
        secretCodeSalt,
        secretCodeHash,
        secretCodeIterations,
        relockOption: RELOCK_OPTIONS[relockOption] || RELOCK_OPTIONS.RELAUNCH,
        hideNotification: hideNotification ?? true,
        deleteScheduleNotification: deleteScheduleNotification ?? true,
      };
      reassignCurrentWalletIfHiddenState(state);
    },
    // Hidden wallets restored from the vault without their keys (sealed with
    // their code): a hidden entry with the code's check values, nothing
    // else. Revealing one with its code rebuilds it (revealHiddenWallet).
    addHiddenWalletPlaceholders: (state, {payload}) => {
      for (const {clientId, hideSettings} of payload?.wallets || []) {
        if (!clientId || findWalletByClientId(state, clientId)) {
          continue;
        }
        if (!hideSettings?.secretCodeHash || !hideSettings?.secretCodeSalt) {
          continue;
        }
        state.allWallets.push({
          clientId,
          walletName: 'Hidden wallet',
          coins: [],
          isHiddenPlaceholder: true,
          hideSettings: {
            ...hideSettings,
            isHidden: true,
            relockOption: RELOCK_OPTIONS.RELAUNCH,
          },
        });
      }
    },
    removeHiddenWalletPlaceholder: (state, {payload}) => {
      state.allWallets = state.allWallets.filter(
        wallet =>
          !(
            wallet?.clientId === payload?.clientId &&
            wallet?.isHiddenPlaceholder
          ),
      );
    },
    // A hidden wallet's keys leave memory (its sealed copy is in the vault).
    // Its code's check values stay: they are what reveals it.
    clearWalletKeys: (state, {payload}) => {
      const ids = new Set(payload?.clientIds || []);
      state.allWallets = current(state).allWallets.map(wallet => {
        if (!ids.has(wallet?.clientId)) {
          return wallet;
        }
        const stripped = stripWalletSecrets(wallet);
        return wallet?.hideSettings
          ? {...stripped, hideSettings: wallet.hideSettings}
          : stripped;
      });
    },
    clearWalletHideSettings: (state, {payload}) => {
      const currentWallet = getWalletByClientId(state, payload?.clientId);
      // A wallet that hid itself again is un-hidden only after it is
      // revealed with its code.
      if (currentWallet?.hideSettings?.isHidden) {
        console.warn('clearWalletHideSettings: refused for a hidden wallet');
        return;
      }
      if (currentWallet) {
        currentWallet.hideSettings = undefined;
      }
    },
    setWalletRevealed: (state, {payload}) => {
      const isHidden = !!payload?.isHidden;
      const currentWallet = getWalletByClientId(state, payload?.clientId);
      if (currentWallet?.hideSettings) {
        currentWallet.hideSettings.isHidden = isHidden;
        if (isHidden) {
          reassignCurrentWalletIfHiddenState(state);
        }
      }
    },
    // The user has closed the list on the Home page.
    forgetMissingAddresses: (state, {payload}) => {
      const wallet = getWalletByClientId(state, payload?.clientId);
      if (wallet && !wallet.hideSettings?.isHidden) {
        delete wallet.missingAddresses;
      }
    },
    rehideWalletsOnBackground: state => {
      state.allWallets.forEach(item => {
        if (item?.hideSettings?.relockOption === RELOCK_OPTIONS.BACKGROUND) {
          item.hideSettings.isHidden = true;
        }
      });
      reassignCurrentWalletIfHiddenState(state);
    },
    reassignCurrentWalletIfHidden: state => {
      reassignCurrentWalletIfHiddenState(state);
    },
    // `clientId`: only this wallet (one just opened with its code; at sign-in
    // its keys were still sealed).
    resetCoinsToDefaultAddressForPrivacyMode: (state, {payload}) => {
      const onlyWallet = payload?.clientId;
      const allWallets = Array.isArray(state.allWallets)
        ? [...state.allWallets]
        : [];
      const newWallet = [];
      for (let i = 0; i < allWallets.length; i++) {
        const currentWallet = allWallets[i] || {};
        if (
          currentWallet?.privacyMode &&
          (!onlyWallet || currentWallet.clientId === onlyWallet)
        ) {
          currentWallet.coins = currentWallet.coins.map(item => {
            const defaultAddress = getDefaultAddress(item);
            return defaultAddress ? {...item, ...defaultAddress} : item;
          });
          currentWallet.chain_existing_coin = extractChainExistingCoins(
            currentWallet.chain_existing_coin,
            currentWallet.coins,
          );
        }
        newWallet[i] = currentWallet;
      }
      state.allWallets = newWallet;
    },
    removeEVMDeriveAddresses: (state, action) => {
      const currentWallet = getWalletByClientId(
        state,
        action?.payload?.clientId,
      );
      if (!currentWallet) {
        throw new Error('cannot update name because invalid clientId');
      }
      const allCoins = Array.isArray(currentWallet.coins)
        ? [...currentWallet.coins]
        : [];
      currentWallet.coins = allCoins.map(item => {
        // Only what the switch added (addEVMAndTronDeriveAddresses): Bitcoin
        // has several addresses of its own.
        if (
          isEVMChain(item?.chain_name) ||
          ['tron', 'solana'].includes(item?.chain_name)
        ) {
          const customDeriveAddresses =
            item?.deriveAddresses?.filter(
              (subItem, index) => !index || !!subItem?.isCustom,
            ) || [];
          return {
            ...item,
            ...getDefaultAddress(item),
            deriveAddresses:
              customDeriveAddresses?.length > 1 ? customDeriveAddresses : null,
          };
        } else {
          return item;
        }
      });
      currentWallet.chain_existing_coin = extractChainExistingCoins(
        currentWallet.chain_existing_coin,
        currentWallet.coins,
      );
      currentWallet.isEVMAddressesAdded = false;
    },
    addPendingTransactions: (state, action) => {
      const key = action?.payload?.key;
      const value = action?.payload?.value;
      const previousPendingTransactions = Array.isArray(
        state.pendingTransactions[key],
      )
        ? state.pendingTransactions[key]
        : [];
      if (key && value) {
        // The same signed payment can go out again, after a lost answer.
        const hash = value.hash?.toLowerCase();
        state.pendingTransactions[key] = [
          value,
          ...previousPendingTransactions.filter(
            item => !hash || item?.hash?.toLowerCase() !== hash,
          ),
        ];
      } else {
        console.warn('addPendingTransactions not have correct payload');
      }
    },
    setPendingTransactions: (state, action) => {
      const key = action?.payload?.key;
      const value = action?.payload?.value;
      if (key && Array.isArray(value)) {
        state.pendingTransactions[key] = value;
      } else {
        console.warn('setPendingTransactions not have correct payload');
      }
    },
    removePendingTransactions: (state, action) => {
      const key = action?.payload?.key;
      const value = action?.payload?.value;
      const previousPendingTransactions = Array.isArray(
        state.pendingTransactions[key],
      )
        ? state.pendingTransactions[key]
        : [];
      if (key && value) {
        state.pendingTransactions[key] = previousPendingTransactions.filter(
          item => item.hash?.toLowerCase() !== value?.toLowerCase(),
        );
      } else {
        console.warn('removePendingTransactions not have correct payload');
      }
    },
    setMasterClientId: (state, action) => {
      state.masterClientId = action?.payload;
    },
    createClientIdIfNotExist: state => {
      const allWallets = state.allWallets;
      state.allWallets = allWallets.map(item => ({
        ...item,
        clientId: item?.clientId || v4(),
      }));
    },
    setFailedTransaction: (state, action) => {
      state.failedTransaction = action?.payload;
    },
    removeUnClaimedLightningBTC: (state, action) => {
      const payload = action?.payload;
      const {txid, vout} = payload?.txData || {};
      const existingCoinId = payload?.existingCoinId;
      const existingCurrentWalletClientId =
        payload?.existingCurrentWalletClientId;
      const currentWallet = existingCurrentWalletClientId
        ? getWalletByClientId(state, existingCurrentWalletClientId)
        : getCurrentWallet(state);
      if (!currentWallet) {
        console.warn('removeUnClaimedLightningBTC: wallet not found');
        return;
      }
      const coin = currentWallet.coins?.find(
        item => item?._id === existingCoinId,
      );
      if (coin && Array.isArray(coin.listOfUnClaimedDeposits)) {
        coin.listOfUnClaimedDeposits = coin.listOfUnClaimedDeposits.filter(
          item2 => !(item2.txid === txid && item2.vout === vout),
        );
      }
    },
    addCoinsToWallet: (state, action) => {
      const {clientId, coins} = action?.payload;
      if (!clientId) {
        console.warn('clientId is incorrect', clientId);
        return;
      }
      if (!Array.isArray(coins) || coins.length === 0) {
        console.warn('coins is incorrect', clientId);
        return;
      }
      const wallet = findAnsweredWallet(state, clientId);
      if (!wallet) {
        console.warn('wallet not found', clientId);
        return;
      }
      addCoinsTo(
        wallet,
        coins.map(item => ({...item, isInWallet: true})),
      );
    },
    addLastCoinScanData: (state, action) => {
      const {clientId} = action?.payload;
      if (!clientId) {
        console.warn('clientId is incorrect', clientId);
        return;
      }
      const wallet = getWalletByClientId(state, clientId);
      if (!wallet) {
        console.warn('wallet not found', clientId);
        return;
      }
      wallet.lastCoinsScanTimestamp = new Date().toISOString();
    },
    // The scan's result was lost: it may be made again today.
    clearLastCoinScanData: (state, {payload}) => {
      const wallet = findWalletByClientId(state, payload?.clientId);
      if (wallet) {
        wallet.lastCoinsScanTimestamp = null;
      }
    },
    dismissCoinSyncBanner: (state, action) => {
      const clientId = action?.payload?.clientId;
      if (!clientId) {
        console.warn('clientId is required to dismiss coin sync banner');
        return;
      }
      const wallet = state.allWallets?.find(
        item => item?.clientId === clientId,
      );
      if (!wallet) {
        console.warn('wallet not found for clientId', clientId);
        return;
      }
      wallet.isCoinSyncBannerDismissed = true;
    },
  },
  extraReducers: builder => {
    // Also without hydrateWalletSecrets: a new account, or one restored from
    // this device.
    builder.addCase('auth/vaultUnlocked', state => {
      state.areKeysCleared = false;
    });
    // Every rate is in the old currency now; the next refresh of a wallet
    // brings the new ones.
    builder.addCase(setLocalCurrency, state => {
      state.allWallets = (state.allWallets || []).map(wallet =>
        Array.isArray(wallet?.coins)
          ? {...wallet, coins: wallet.coins.map(withoutRate)}
          : wallet,
      );
      state.ratesDroppedCount = (state.ratesDroppedCount ?? 0) + 1;
    });
    builder.addCase(refreshAllWalletsCoins.pending, state => {
      state.isRefreshingAllWallets = true;
    });
    const endRefreshAll = state => {
      state.isRefreshingAllWallets = false;
      state.refreshingWalletClientId = null;
    };
    builder.addCase(refreshAllWalletsCoins.fulfilled, endRefreshAll);
    builder.addCase(refreshAllWalletsCoins.rejected, endRefreshAll);
    builder.addCase(refreshCoins.pending, (state, {meta}) => {
      // Same resolution as the thunk: explicit override, else current wallet.
      const clientId = meta.arg?.walletClientId || state.currentWalletClientId;
      if (!clientId) {
        return;
      }
      if (!state.refreshCoinsRequestIds) {
        state.refreshCoinsRequestIds = {};
      }
      state.refreshCoinsRequestIds[clientId] = meta.requestId;
    });
    builder.addCase(refreshCoins.fulfilled, (state, {payload, meta}) => {
      const coinData = payload.coinData;
      const clientId = payload.currentWalletClientId;
      const latestRequestId = state.refreshCoinsRequestIds?.[clientId];
      if (latestRequestId && latestRequestId !== meta.requestId) {
        // A newer refresh of this wallet started after this one; its result
        // is (or will be) fresher, so don't overwrite it with stale coins.
        // The id is kept (not cleared on completion) so an older request
        // that finishes even later is still recognised as stale.
        return;
      }
      const currentWallet = findWalletByClientId(state, clientId);
      // Hidden or locked since the refresh started: these coins still carry its
      // keys.
      if (currentWallet?.hideSettings?.isHidden || state.areKeysCleared) {
        return;
      }
      if (Array.isArray(coinData) && currentWallet) {
        // A refresh that started before repairKnownBadContracts (e.g. an
        // interval running behind the lock screen) returns snapshots with the
        // bad contract; keep the repaired coin instead of undoing the repair.
        const refreshedById = byCoinId(coinData);
        const startedById = byCoinId(payload.startedWith);
        // `original`: the stored objects themselves, to see which changed.
        const storedCoins = original(currentWallet)?.coins || [];
        const coins = storedCoins
          // A coin of a chain this version does not know is dropped. One that
          // was added since the refresh started is not.
          .filter(
            stored =>
              refreshedById.has(stored?._id) || !startedById.has(stored?._id),
          )
          .map(stored => {
            const refreshed = refreshedById.get(stored?._id);
            const started = startedById.get(stored?._id);
            return !refreshed ||
              isStaleBeforeRepair(refreshed, stored) ||
              (started && started.address !== stored.address)
              ? stored
              : {
                  ...keepCatalogFields(refreshed, stored),
                  ...pickChangedMeanwhile(started, stored, refreshed),
                };
          });
        currentWallet.coins = coins;
        currentWallet.chain_existing_coin = extractChainExistingCoins(
          currentWallet.chain_existing_coin,
          coins,
        );
        // extractChainExistingCoins never overwrites an entry; mirror the
        // Hedera legacy-address migration and the later-assigned account id.
        const hederaCoin = coins.find(
          item => item?.chain_name === 'hedera' && item?.type === 'coin',
        );
        const hederaExisting = currentWallet.chain_existing_coin?.hedera;
        if (hederaCoin && hederaExisting) {
          if (hederaCoin.address) {
            hederaExisting.address = hederaCoin.address;
          }
          if (hederaCoin.accountId) {
            hederaExisting.accountId = hederaCoin.accountId;
          }
        }
      }
    });
    builder.addCase(syncCoinsWithServer.fulfilled, (state, {payload}) => {
      (payload?.newCoinsOfWallets || []).forEach(({clientId, coins}) => {
        const wallet = findAnsweredWallet(state, clientId);
        if (wallet) {
          addCoinsTo(wallet, coins);
        }
      });
      (state.allWallets || []).forEach(wallet => {
        wallet.coins = refreshCoinsFromCatalog(
          wallet.coins || [],
          payload?.catalog,
        );
      });
    });
    builder.addCase(refreshCurrentCoin.fulfilled, (state, {payload}) => {
      if (payload?.updatedCurrentCoin) {
        // Same wallet the thunk refreshed — may differ from the current one
        // when a caller passed a wallet override (Exchange from-asset).
        // Null when it was deleted or hidden since: see refreshCoins.fulfilled.
        const currentWallet = findAnsweredWallet(state, payload.walletClientId);
        if (!currentWallet) {
          return;
        }
        // `original`: the stored objects themselves, to see which changed.
        const allCoins = [...(original(currentWallet)?.coins || [])];
        const updatedCurrentCoin = payload?.updatedCurrentCoin;
        const updatedNativeCoin = payload?.updatedNativeCoin;
        const foundIndex = allCoins.findIndex(
          item => item?._id === updatedCurrentCoin?._id,
        );
        // The same coin has the same _id in every wallet. A snapshot of
        // another address (another wallet's coin, or the address the user had
        // before) is not this coin's.
        if (
          foundIndex === -1 ||
          allCoins[foundIndex]?.address !== payload.refreshedAddress
        ) {
          return;
        }
        // Same guard as refreshCoins.fulfilled: a snapshot taken before the
        // coin's contract was repaired must not overwrite the repaired coin.
        if (!isStaleBeforeRepair(updatedCurrentCoin, allCoins[foundIndex])) {
          allCoins[foundIndex] = {
            ...keepCatalogFields(updatedCurrentCoin, allCoins[foundIndex]),
            ...pickChangedMeanwhile(
              payload.startedWith?.currentCoin,
              allCoins[foundIndex],
              updatedCurrentCoin,
              payload.askedFields,
            ),
          };
        }
        const foundNativeCoinIndex = updatedNativeCoin
          ? allCoins.findIndex(item => item?._id === updatedNativeCoin?._id)
          : -1;
        if (
          foundNativeCoinIndex !== -1 &&
          allCoins[foundNativeCoinIndex]?.address ===
            payload.refreshedNativeAddress
        ) {
          allCoins[foundNativeCoinIndex] = {
            ...keepCatalogFields(
              updatedNativeCoin,
              allCoins[foundNativeCoinIndex],
            ),
            ...pickChangedMeanwhile(
              payload.startedWith?.nativeCoin,
              allCoins[foundNativeCoinIndex],
              updatedNativeCoin,
            ),
          };
        }
        currentWallet.coins = allCoins;
        currentWallet.chain_existing_coin = extractChainExistingCoins(
          currentWallet.chain_existing_coin,
          allCoins,
        );
      }
    });
    builder.addCase(fetchTransactionByHash.fulfilled, (state, {payload}) => {
      if (!payload?.recentTransaction) {
        return;
      }
      const {recentTransaction, coinId, walletClientId} = payload;
      const currentWallet = findAnsweredWallet(state, walletClientId);
      if (!currentWallet) {
        return;
      }
      const allCoins = Array.isArray(currentWallet.coins)
        ? [...currentWallet.coins]
        : [];
      const foundIndex = allCoins.findIndex(item => item?._id === coinId);
      if (foundIndex !== -1) {
        allCoins[foundIndex] = {...allCoins[foundIndex], recentTransaction};
        currentWallet.coins = allCoins;
      }
    });
    builder.addCase(addOrToggleCoinInWallet.fulfilled, (state, {payload}) => {
      const {newCoin, existingCoinId} = payload || {};
      const wallet = findAnsweredWallet(state, payload?.walletClientId);
      if (!wallet) {
        return;
      }
      if (existingCoinId) {
        wallet.coins = (wallet.coins || []).map(item =>
          item._id === existingCoinId
            ? {...item, isInWallet: !item?.isInWallet}
            : item,
        );
      }
      addCoinsTo(wallet, newCoin ? [newCoin] : []);
    });
    builder.addCase(addCoinGroup.fulfilled, (state, {payload}) => {
      const wallet = findAnsweredWallet(state, payload.currentWalletClientId);
      if (!wallet) {
        return;
      }
      wallet.coins = (wallet.coins || []).map(item =>
        payload.existingCoins?.some(coin => isSameCoin(coin, item))
          ? {...item, isInWallet: true}
          : item,
      );
      addCoinsTo(wallet, payload.newCoins || []);
    });
    builder.addCase(addToken.fulfilled, (state, {payload, meta}) => {
      const wallet = findAnsweredWallet(state, meta?.walletClientId);
      if (payload && wallet) {
        addCoinsTo(wallet, [payload]);
      }
    });
    builder.addCase(createWalletsBatch.fulfilled, (state, {payload}) => {
      // One that is in the list by now (a second restore at the same time)
      // stays as it is: deleting one of two with one id would delete both.
      const newWallets = (payload?.newWallets || []).filter(
        wallet => !findWalletByClientId(state, wallet?.clientId),
      );
      if (newWallets.length > 0) {
        // One that was deleted before and is restored now is no longer deleted.
        const restoredIds = newWallets.map(wallet => wallet?.clientId);
        state.deletedWalletIds = (state.deletedWalletIds || []).filter(
          id => !restoredIds.includes(id),
        );
        state.allWallets = [
          ...state.allWallets,
          ...newWallets.map(w => ({
            ...w,
            chain_existing_coin: extractChainExistingCoins(
              w.chain_existing_coin,
              w.coins,
            ),
          })),
        ];
      }
    });
    builder.addCase(createWallet.fulfilled, (state, {payload}) => {
      const newStoreWallet = payload?.newStoreWallet;
      // A wallet rebuilt under its own id twice at once (two taps on a
      // restored hidden wallet): the first one stays, with what the user has
      // done to it since.
      if (
        !payload?.replace &&
        state.allWallets.some(
          wallet =>
            wallet?.clientId === newStoreWallet.clientId &&
            !wallet.isHiddenPlaceholder,
        )
      ) {
        return;
      }
      const isFromImportWallet = payload?.isFromImportWallet;
      const privateKey = payload?.privateKey;
      const address = payload?.address;
      const chain_name = payload?.chain_name;
      const isImportWalletWithPrivateKey =
        payload?.isImportWalletWithPrivateKey;
      newStoreWallet.updateTimestamp = Date.now();
      // A private key has no phrase to confirm.
      newStoreWallet.isBackedup =
        isFromImportWallet &&
        (!payload?.isRebuilt || !!isImportWalletWithPrivateKey);
      newStoreWallet.isImported = isFromImportWallet;
      newStoreWallet.isImportWalletWithPrivateKey =
        isImportWalletWithPrivateKey;
      newStoreWallet.privateKey = privateKey;
      newStoreWallet.address = address;
      newStoreWallet.chain_name = chain_name;
      newStoreWallet.isEVMAddressesAdded = false;
      newStoreWallet.coinsSortOption = 'default';
      newStoreWallet.chain_existing_coin = extractChainExistingCoins(
        newStoreWallet.chain_existing_coin,
        newStoreWallet.coins,
      );

      // coinsAdapter.addMany(newCoinsState, payload.newStoreWallet.coins);
      // Add the new wallet to the wallets state
      if (payload.replace) {
        state.allWallets = [newStoreWallet];
      } else {
        // A hidden wallet's placeholder is replaced by the wallet rebuilt
        // under its id (in the same step, so there is never a moment with
        // neither or both).
        const allWallets = state.allWallets.filter(
          wallet =>
            !(
              wallet?.isHiddenPlaceholder &&
              wallet?.clientId === newStoreWallet.clientId
            ),
        );
        state.allWallets = [...allWallets, newStoreWallet];
        // A wallet rebuilt in the background does not take the user away
        // from the wallet they are looking at.
        if (!payload.keepCurrentWallet) {
          state.currentWalletClientId = newStoreWallet.clientId;
        }
      }
    });
    builder.addCase(
      addEVMAndTronDeriveAddresses.fulfilled,
      (state, {payload}) => {
        const currentWallet = findAnsweredWallet(
          state,
          payload?.currentWalletClientId,
        );
        const tronDeriveAddresses = payload?.tronDeriveAddresses;
        const evmDeriveAddresses = payload?.evmDeriveAddresses;
        const solanaDeriveAddresses = payload?.solanaDeriveAddresses;
        if (
          // Switched off again while the addresses were made.
          currentWallet?.isEVMAddressesAdded &&
          Array.isArray(evmDeriveAddresses) &&
          evmDeriveAddresses.length
        ) {
          const allCoins = Array.isArray(currentWallet.coins)
            ? [...currentWallet.coins]
            : [];

          currentWallet.coins = allCoins.map(item => {
            const oldDeriveAddress = item?.deriveAddresses;

            const isEVM = isEVMChain(item?.chain_name);
            if (isEVM) {
              return {
                ...item,
                deriveAddresses: getUniqueAccounts(
                  oldDeriveAddress,
                  evmDeriveAddresses,
                ),
              };
            } else if (item?.chain_name === 'tron') {
              return {
                ...item,
                deriveAddresses: getUniqueAccounts(
                  oldDeriveAddress,
                  tronDeriveAddresses,
                ),
              };
            } else if (item?.chain_name === 'solana') {
              return {
                ...item,
                deriveAddresses: getUniqueAccounts(
                  oldDeriveAddress,
                  solanaDeriveAddresses,
                ),
              };
            } else {
              return item;
            }
          });
        }
      },
    );
    builder.addCase(
      add50AddressesOnCurrentCoin.fulfilled,
      (state, {payload}) => {
        const currentWallet = findAnsweredWallet(
          state,
          payload?.currentWalletClientId,
        );
        const chainName = payload?.chain_name;
        const deriveAddresses = payload?.deriveAddresses;
        if (
          currentWallet &&
          Array.isArray(deriveAddresses) &&
          deriveAddresses.length &&
          chainName
        ) {
          const allCoins = Array.isArray(currentWallet.coins)
            ? [...currentWallet.coins]
            : [];

          currentWallet.coins = allCoins.map(item => {
            const oldDeriveAddress = item?.deriveAddresses;
            const isSelectedEvm = isEVMChain(chainName);
            const isEVM = isEVMChain(item?.chain_name);
            if ((isEVM && isSelectedEvm) || item?.chain_name === chainName) {
              return {
                ...item,
                deriveAddresses: mergeUniqueAccounts(
                  oldDeriveAddress,
                  deriveAddresses,
                ),
              };
            } else {
              return item;
            }
          });
        }
      },
    );
    builder.addCase(addCustomDeriveAddress.fulfilled, (state, {payload}) => {
      const currentWallet = findAnsweredWallet(
        state,
        payload?.currentWalletClientId,
      );
      const chain_name = payload?.chain_name;
      const account = payload?.account;
      if (
        currentWallet &&
        account?.privateKey &&
        account?.address &&
        account?.derivePath &&
        chain_name
      ) {
        const allCoins = Array.isArray(currentWallet.coins)
          ? [...currentWallet.coins]
          : [];
        currentWallet.coins = allCoins.map(item =>
          addAccount(item, chain_name, account),
        );
      } else {
        console.warn('some payload missing addCustomDeriveAddress');
      }
    });
  },
});

export const {
  markBatchDelegationCleared,
  setRefreshingWalletClientId,
  setCurrentCoin,
  setWalletChainExistingCoin,
  updateWalletName,
  setCurrentWalletClientId,
  updateUserCoins,
  setCoinsInCurrentWallet,
  deleteWallet,
  resetWallet,
  hydrateWalletSecrets,
  clearWalletSecrets,
  setBackedUp,
  setWalletConnect,
  setWalletConnectWalletData,
  removeWalletConnectSession,
  removeAllWalletConnectSession,
  resetNfts,
  setIsAddMoreAddressPopupHidden,
  updateCurrentCoin,
  updateIsEVMAddressesAdded,
  removeEVMDeriveAddresses,
  deleteDeriveAddressInCurrentCoin,
  deleteMultipleDeriveAddressesInCurrentCoin,
  setSelectedDeriveAddress,
  updateContractAddress,
  repairKnownBadContracts,
  setWalletPosition,
  rearrangeWallet,
  addPendingTransactions,
  setPendingTransactions,
  removePendingTransactions,
  setIsAdding50MoreAddresses,
  rearrangeCurrentWalletCoins,
  sortCurrentWalletCoins,
  setCurrentWalletCoinsPosition,
  sortWallets,
  togglePrivacyMode,
  setWalletHideSettings,
  clearWalletHideSettings,
  clearWalletKeys,
  addHiddenWalletPlaceholders,
  removeHiddenWalletPlaceholder,
  forgetMissingAddresses,
  setWalletRevealed,
  rehideWalletsOnBackground,
  reassignCurrentWalletIfHidden,
  resetCoinsToDefaultAddressForPrivacyMode,
  setMasterClientId,
  resetIsAdding50MoreAddresses,
  createClientIdIfNotExist,
  deleteCoin,
  setFailedTransaction,
  removeUnClaimedLightningBTC,
  addCoinsToWallet,
  addLastCoinScanData,
  clearLastCoinScanData,
  dismissCoinSyncBanner,
} = walletsSlice.actions;
// export default walletsSlice.reducer;
// // Export the action creators
// export const {updateWalletName, setCurrentWalletIndex, updateUserCoins} =
//   walletsSlice.actions;

// // Export the reducer
