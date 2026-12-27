import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import {stripCoinKeyMaterial} from 'dok-wallet-blockchain-networks/helper/catalogCoin';
import {
  selectAllWallets,
  selectCurrentWalletClientId,
  isCoinScanAvailableForTimestamp,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {getPrice} from 'dok-wallet-blockchain-networks/service/coinMarketCap';
import {
  keepRateOfCurrency,
  withoutRate,
} from 'dok-wallet-blockchain-networks/helper/coinRate';
import {setLocalCurrency} from 'dok-wallet-blockchain-networks/redux/settings/settingsSlice';
import {getLocalCurrency} from 'dok-wallet-blockchain-networks/redux/settings/settingsSelectors';
import {
  validateSupportedChain,
  generateUniqueKeyForChain,
  isEVMChain,
  checkValidChainForWalletImportWithPrivateKey,
} from 'dok-wallet-blockchain-networks/helper';
import {fetchCurrenciesAPI} from 'dok-wallet-blockchain-networks/service/dokApi';
import {createWalletForChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {
  addLastCoinScanData,
  clearLastCoinScanData,
  setWalletChainExistingCoin,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {getCoinSnapshot} from 'dok-wallet-blockchain-networks/service/wallet.service';
import {selectIsSyncing} from 'dok-wallet-blockchain-networks/redux/coinSync/coinSyncSelectors';
import {toChainExistingEntry} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';
import {
  clearsKeysOfAllWallets,
  clearsKeysOfSomeWallets,
  getClearedWalletIds,
} from 'dok-wallet-blockchain-networks/redux/wallets/keyCopies';
import BigNumber from 'bignumber.js';
import {selectCustomRpcUrlByChainAndWallet} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSelectors';

const initialState = {
  // Status: 'idle' | 'fetching' | 'creating_wallets' | 'syncing' | 'completed' | 'error'
  status: 'idle',

  // Only coins with balance (not all coins)
  coinsWithBalance: [],

  // Progress tracking
  totalCoins: 0,
  scannedCoins: 0,
  // Those no server gave an answer for.
  uncheckedCoins: 0,
  // Stopped by the user, who was told that it counts as today's scan.
  isCancelled: false,

  // Current coin being scanned (for display)
  currentSyncingCoin: null,

  // Wallet clientId where syncing started (to add coins to correct wallet)
  syncingWalletClientId: null,

  // Wallet name where syncing started (for display)
  syncingWalletName: null,

  // Error
  error: null,

  // requestId of the scan instance that owns this state. Stale thunk
  // instances (cancelled, then superseded by a new scan) check this and
  // stop touching the state.
  activeRequestId: null,
};

// Get unique chain keys from coins (EVM chains share 'ethereum' key)
const getUniqueChainKeys = coins => {
  const chainSet = new Set();
  coins.forEach(coin => {
    if (coin?.chain_name) {
      const key = isEVMChain(coin.chain_name) ? 'ethereum' : coin.chain_name;
      chainSet.add(key);
    }
  });
  return Array.from(chainSet);
};

// Get existing chain wallet from current wallet's coins
const getExistingChainWallet = (walletCoins, chainKey) => {
  const isEVM = chainKey === 'ethereum';
  const foundCoin = walletCoins.find(coin => {
    if (isEVM) {
      return isEVMChain(coin?.chain_name) && coin?.address && coin?.privateKey;
    }
    return coin?.chain_name === chainKey && coin?.address && coin?.privateKey;
  });

  if (foundCoin) {
    return foundCoin;
  }
  return null;
};

// Main sync thunk - seamless real-time flow
export const syncAllCoins = createAsyncThunk(
  'coinSync/syncAllCoins',
  async (args, thunkAPI) => {
    const state = thunkAPI.getState();
    // Scan the requested wallet (may differ from the active one), falling
    // back to the current wallet when no walletClientId is provided.
    const targetWalletClientId =
      args?.walletClientId || selectCurrentWalletClientId(state);
    const targetWallet = selectAllWallets(state)?.find(
      item => item?.clientId === targetWalletClientId,
    );
    if (!targetWallet) {
      return thunkAPI.rejectWithValue('Wallet not found');
    }

    // Every exit that checked all coins must record the scan timestamp so the
    // 24-hour cooldown arms even when a scan finds nothing new to check.
    const finishScanSuccess = () => {
      thunkAPI.dispatch(addLastCoinScanData({clientId: targetWalletClientId}));
      return {success: true};
    };

    // True once this scan was cancelled or superseded by a newer scan -
    // checked after every await so a stale instance stops touching state.
    const isScanAborted = () => {
      const currentState = thunkAPI.getState();
      return (
        currentState.coinSync.status === 'idle' ||
        currentState.coinSync.activeRequestId !== thunkAPI.requestId
      );
    };
    const walletCoins = targetWallet?.coins || [];
    const userCoins = walletCoins.filter(coin => coin?.isInWallet);
    const isPrivateKeyWallet = !!targetWallet?.isImportWalletWithPrivateKey;

    // Get existing chain wallets stored in the wallet
    const existingChainWallets = targetWallet?.chain_existing_coin || {};

    // Step 1: Fetch all supported coins
    thunkAPI.dispatch(setStatus('fetching'));
    thunkAPI.dispatch(setSyncingWalletClientId(targetWalletClientId));
    thunkAPI.dispatch(setSyncingWalletName(targetWallet?.walletName || null));
    const resp = await fetchCurrenciesAPI({status: false, ignoreLimit: true});
    if (isScanAborted()) {
      return {success: false, cancelled: true};
    }
    const allCoins = resp?.data?.data;
    // The server always has coins: without them nothing was checked.
    if (!allCoins?.length) {
      throw new Error('The coin list could not be loaded');
    }

    // Step 2: Filter out coins already in wallet
    const existingKeys = new Set(
      userCoins.map(c => generateUniqueKeyForChain(c)),
    );
    let coinsToCheck = allCoins.filter(
      coin => !existingKeys.has(generateUniqueKeyForChain(coin)),
    );
    coinsToCheck = coinsToCheck.filter(coin =>
      validateSupportedChain(coin?.chain_name),
    );

    // For private key wallets, filter to compatible chains only
    if (isPrivateKeyWallet) {
      coinsToCheck = coinsToCheck.filter(coin =>
        checkValidChainForWalletImportWithPrivateKey({
          currentWallet: targetWallet,
          currentCoin: coin,
        }),
      );
    }

    if (coinsToCheck.length === 0) {
      return finishScanSuccess();
    }

    // Set total coins for progress tracking
    thunkAPI.dispatch(setTotalCoins(coinsToCheck.length));

    // Step 3: Create wallets for unique chains (blocking)
    // First check existing wallets in redux state and current wallet coins
    thunkAPI.dispatch(setStatus('creating_wallets'));
    const uniqueChainKeys = getUniqueChainKeys(coinsToCheck);
    const chainWallets = {...existingChainWallets};

    for (const chainKey of uniqueChainKeys) {
      // Skip if already have wallet for this chain
      if (chainWallets[chainKey]) {
        continue;
      }

      // Check if current wallet already has a coin with this chain
      const existingWallet = getExistingChainWallet(walletCoins, chainKey);
      if (existingWallet) {
        // The six chain-wallet fields only: the coin itself carries every
        // derive key, which must never be copied into chain_existing_coin.
        chainWallets[chainKey] = toChainExistingEntry(existingWallet);
        continue;
      }

      try {
        if (isPrivateKeyWallet) {
          const isCompatible = checkValidChainForWalletImportWithPrivateKey({
            currentWallet: targetWallet,
            currentCoin: {chain_name: chainKey},
          });
          if (!isCompatible) continue;
        }
        const customRPC = selectCustomRpcUrlByChainAndWallet(
          chainKey,
          targetWallet?.clientId,
        )(state);

        const {wallet} = await createWalletForChain(
          targetWallet.phrase,
          {chain_name: chainKey},
          targetWallet,
          customRPC,
        );

        if (wallet) {
          chainWallets[chainKey] = toChainExistingEntry(wallet);
        }
      } catch (error) {
        console.warn(`Failed to create wallet for ${chainKey}:`, error);
      }
    }

    if (isScanAborted()) {
      return {success: false, cancelled: true};
    }

    // Store wallets in the specific wallet's state for reuse
    thunkAPI.dispatch(
      setWalletChainExistingCoin({
        clientId: targetWalletClientId,
        chainWallets,
      }),
    );
    // Pass the target wallet explicitly to getCoinSnapshot (it falls back to
    // the CURRENT wallet when given null, which would scan the wrong wallet).
    const targetWalletWithChains = {
      ...targetWallet,
      chain_existing_coin: chainWallets,
    };

    // Step 4: Check balances for all coins (real-time updates)
    thunkAPI.dispatch(setStatus('syncing'));

    // Get prices for all coins
    const symbols = [...new Set(coinsToCheck.map(c => c.symbol))].join(',');
    const localCurrency = state.settings?.localCurrency || 'USD';
    let priceObj = {};
    try {
      priceObj = await getPrice(symbols, localCurrency);
    } catch (e) {
      console.warn('Failed to fetch prices');
    }

    let cancelled = false;
    for (let i = 0; i < coinsToCheck.length; i++) {
      // Check if cancelled or superseded by a newer scan
      if (isScanAborted()) {
        cancelled = true;
        break;
      }

      // A catalogue entry never brings its own address or keys.
      const coin = stripCoinKeyMaterial(coinsToCheck[i]);

      // Update current scanning coin and progress
      thunkAPI.dispatch(setCurrentSyncingCoin(coin));
      thunkAPI.dispatch(setScannedCoins(i + 1));

      // Validate chain support
      if (!validateSupportedChain(coin?.chain_name)) {
        continue;
      }
      try {
        const result = await getCoinSnapshot(
          state,
          coin,
          targetWalletWithChains,
          priceObj,
          false,
          false,
          false,
          false,
        );

        // Re-check after the await: a cancel/new scan may have happened
        // while this coin's balance was being fetched.
        if (isScanAborted()) {
          cancelled = true;
          break;
        }

        if (result?.isBalanceUnread) {
          thunkAPI.dispatch(addUncheckedCoin());
        }
        if (
          new BigNumber(result?.totalBalance || 0).isGreaterThan(
            new BigNumber(0),
          )
        ) {
          thunkAPI.dispatch(
            addCoinWithBalance({
              // The scan takes a while: the currency may have changed.
              ...keepRateOfCurrency(
                result,
                localCurrency,
                getLocalCurrency(thunkAPI.getState()) || 'USD',
              ),
              isSelected: true,
            }),
          );
        }
      } catch (e) {
        console.error('error in sync coin', e);
        if (!isScanAborted()) {
          thunkAPI.dispatch(addUncheckedCoin());
        }
      }
    }

    if (cancelled) {
      return {success: false, cancelled: true};
    }

    // Some networks gave no answer: the user can scan again at once.
    if (thunkAPI.getState().coinSync.uncheckedCoins) {
      return {success: true};
    }
    return finishScanSuccess();
  },
  {
    condition: (args, {getState}) => {
      const state = getState();
      const syncStatus = state.coinSync?.status;
      // Prevent concurrent scans
      if (
        syncStatus === 'syncing' ||
        syncStatus === 'fetching' ||
        syncStatus === 'creating_wallets'
      ) {
        return false;
      }
      // Enforce 1 scan per 24 hours per wallet
      const walletClientId =
        args?.walletClientId || selectCurrentWalletClientId(state);
      const wallet = selectAllWallets(state)?.find(
        item => item?.clientId === walletClientId,
      );
      const lastScanTimestamp = wallet?.lastCoinsScanTimestamp;
      if (!isCoinScanAvailableForTimestamp(lastScanTimestamp)) {
        return false;
      }
    },
  },
);

// Cancel the running scan AND arm the 24h cooldown for the wallet being
// scanned, so start/cancel loops can't burn RPC resources. Reads the wallet
// clientId before cancelSync because cancelling may reset the slice state.
// Only arms the cooldown while a scan is actually running: a completed scan
// already recorded its timestamp (finishScanSuccess), and syncingWalletClientId
// survives completion/retained partial results, so re-arming here would
// extend the cooldown window.
export const cancelSyncWithCooldown = () => (dispatch, getState) => {
  const state = getState();
  const clientId = state.coinSync?.syncingWalletClientId;
  if (clientId && selectIsSyncing(state)) {
    dispatch(addLastCoinScanData({clientId}));
  }
  dispatch(cancelSync());
};

/**
 * Before the found coins go (a lock, because they hold keys, the scan page of
 * another wallet, the closed banner): coins that were found and not added yet
 * do not count as today's scan. Returns whether there were any.
 */
export const forgetUnaddedScan = () => (dispatch, getState) => {
  const {coinsWithBalance, syncingWalletClientId, isCancelled} =
    getState().coinSync;
  if (!coinsWithBalance.length || !syncingWalletClientId || isCancelled) {
    return false;
  }
  dispatch(clearLastCoinScanData({clientId: syncingWalletClientId}));
  return true;
};

export const coinSyncSlice = createSlice({
  name: 'coinSync',
  initialState,
  reducers: {
    resetCoinSync: state => {
      Object.assign(state, initialState);
    },
    cancelSync: state => {
      // Abort signal: nulling the requestId makes the running thunk
      // instance stop (isScanAborted checks the mismatch) without
      // relying on status being 'idle'.
      state.activeRequestId = null;
      state.currentSyncingCoin = null;
      if (state.coinsWithBalance.length > 0) {
        // Keep partial results so the user can still add the coins that
        // were already found; 'completed' shows the selection UI.
        state.status = 'completed';
        state.isCancelled = true;
        state.uncheckedCoins = 0;
      } else {
        // Nothing found - full reset so no stale data leaks into
        // another wallet's scan screen.
        Object.assign(state, initialState);
      }
    },
    setStatus: (state, action) => {
      state.status = action.payload;
    },
    setSyncingWalletClientId: (state, action) => {
      state.syncingWalletClientId = action.payload;
    },
    setSyncingWalletName: (state, action) => {
      state.syncingWalletName = action.payload;
    },
    setTotalCoins: (state, action) => {
      state.totalCoins = action.payload;
    },
    setScannedCoins: (state, action) => {
      state.scannedCoins = action.payload;
    },
    setCurrentSyncingCoin: (state, action) => {
      state.currentSyncingCoin = action.payload;
    },
    addUncheckedCoin: state => {
      state.uncheckedCoins += 1;
    },
    addCoinWithBalance: (state, action) => {
      state.coinsWithBalance.push(action.payload);
    },
    toggleCoinSelection: (state, action) => {
      const index = action.payload;
      if (state.coinsWithBalance[index]) {
        state.coinsWithBalance[index].isSelected =
          !state.coinsWithBalance[index].isSelected;
      }
    },
    selectAllCoins: state => {
      state.coinsWithBalance.forEach(coin => {
        coin.isSelected = true;
      });
    },
    deselectAllCoins: state => {
      state.coinsWithBalance.forEach(coin => {
        coin.isSelected = false;
      });
    },
    // Persistent per-wallet dismissal lives on the wallet object
    // (wallets slice, dismissCoinSyncBanner) - this only removes a finished
    // scan so the banner stops showing the result.
    dismissBanner: state => {
      if (state.status === 'completed' || state.status === 'error') {
        Object.assign(state, initialState);
      }
    },
  },
  extraReducers: builder => {
    builder
      .addCase(setLocalCurrency, state => {
        state.coinsWithBalance = state.coinsWithBalance.map(withoutRate);
      })
      .addCase(syncAllCoins.pending, (state, action) => {
        state.status = 'fetching';
        state.error = null;
        state.coinsWithBalance = [];
        state.totalCoins = 0;
        state.scannedCoins = 0;
        state.uncheckedCoins = 0;
        state.isCancelled = false;
        state.currentSyncingCoin = null;
        state.syncingWalletName = null;
        state.activeRequestId = action.meta.requestId;
      })
      .addCase(syncAllCoins.fulfilled, (state, action) => {
        if (state.activeRequestId !== action.meta.requestId) {
          // Stale instance: a newer scan owns the state now
          return;
        }
        if (action.payload?.cancelled) {
          // Cancelled scans must not resurface as 'completed'. This also
          // wipes any coins that trickled in from the in-flight snapshot
          // await after cancelSync fired.
          Object.assign(state, initialState);
          return;
        }
        state.status = 'completed';
        state.currentSyncingCoin = null;
      })
      .addCase(syncAllCoins.rejected, (state, action) => {
        if (state.activeRequestId !== action.meta.requestId) {
          return;
        }
        state.status = 'error';
        state.error = action.error.message;
        state.currentSyncingCoin = null;
      })
      // The found coins hold keys. Without its request id a running scan stops.
      .addMatcher(clearsKeysOfAllWallets, () => initialState)
      .addMatcher(clearsKeysOfSomeWallets, (state, action) =>
        getClearedWalletIds(action).includes(state.syncingWalletClientId)
          ? initialState
          : state,
      );
  },
});

export const {
  resetCoinSync,
  cancelSync,
  setStatus,
  setSyncingWalletClientId,
  setSyncingWalletName,
  setTotalCoins,
  setScannedCoins,
  setCurrentSyncingCoin,
  addCoinWithBalance,
  addUncheckedCoin,
  toggleCoinSelection,
  selectAllCoins,
  deselectAllCoins,
  dismissBanner,
} = coinSyncSlice.actions;

export default coinSyncSlice.reducer;
