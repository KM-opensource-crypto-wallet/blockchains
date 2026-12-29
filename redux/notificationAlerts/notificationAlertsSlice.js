import {createSlice, createAsyncThunk} from '@reduxjs/toolkit';
import {v4} from 'uuid';
import {
  createSubscription,
  updateSubscription,
  deleteSubscription,
  deleteSubscriptionsBulk,
  getSubscriptionsByUser,
} from '../../service/dokApi';
import {
  getMasterClientId,
  isWalletHiddenAndLocked,
  selectAllWallets,
} from '../wallets/walletsSelector';
import {toDirection} from 'dok-wallet-blockchain-networks/helper';

const errorMessage = (err, fallback) =>
  err?.response?.data?.message || err?.message || fallback;

// Two coins of one network can share a symbol: the contract tells them apart,
// and the network's own coin has none. Alerts of older versions can lack it.
const findAlertCoin = (
  wallet,
  {chain_name, symbol, contractAddress, isNative} = {},
) => {
  const contractOf = value => value?.toLowerCase?.() || '';
  return wallet?.coins?.find(
    coin =>
      coin.chain_name === chain_name &&
      coin.symbol === symbol &&
      (contractAddress
        ? contractOf(coin.contractAddress) === contractOf(contractAddress)
        : !isNative || coin.type === 'coin'),
  );
};

/**
 * The coin of a saved alert. Its id is missing when the coin was not in the
 * wallet as the alert was read, and it can be there now.
 */
export const findCoinOfAlert = (wallet, alert) =>
  (alert?.coinId && wallet?.coins?.find(coin => coin._id === alert.coinId)) ||
  findAlertCoin(wallet, {
    chain_name: alert?.chainName,
    symbol: alert?.coinSymbol,
    contractAddress: alert?.contractAddress,
    isNative: alert?.coinType === 'coin',
  });

/*
 * Who owns the alerts on the backend. It used to be the install id
 * (masterClientId), which older versions showed as the Support ID. Now it is
 * an id of its own that is made here, kept on this device and never shown.
 * The alerts an install already has are moved to it once; the new id is used
 * only after the backend confirmed the move, so a failed move changes nothing
 * and is tried again at the next start or alert action.
 */
// The move, or a reset, that is running: only one at a time.
let ownerChange = null;
// Alert writes still on their way under the install id. The move waits for
// them, so it never leaves one behind.
const installIdWrites = new Set();

const moveAlerts = async (dispatch, getState) => {
  const installId = getMasterClientId(getState());
  if (!installId) {
    return;
  }
  // Saved before the backend hears of it: if the answer is lost, the next try
  // uses the same id.
  if (!getState().notificationAlerts?.alertOwnerId) {
    dispatch(setAlertOwnerId(v4()));
  }
  const alertOwnerId = getState().notificationAlerts?.alertOwnerId;
  do {
    await Promise.allSettled([...installIdWrites]);
    const subs = (await getSubscriptionsByUser(installId))?.data;
    if (!Array.isArray(subs)) {
      throw new Error('The alerts could not be read');
    }
    if (subs.length) {
      // One call moves every alert of this install.
      const moved = await updateSubscription(subs[0]._id, {
        userId: installId,
        newUserId: alertOwnerId,
      });
      if (moved?.data?.userId !== alertOwnerId) {
        throw new Error('The backend did not confirm the move');
      }
    }
  } while (installIdWrites.size);
  dispatch(setAlertOwnerReady());
};

/** @returns the id to use for an alert call; never throws. */
const resolveAlertUserId = async ({dispatch, getState}) => {
  if (!getState().notificationAlerts?.isAlertOwnerReady) {
    ownerChange =
      ownerChange ||
      moveAlerts(dispatch, getState)
        .catch(err => console.warn('moveAlerts failed:', err?.message))
        .finally(() => {
          ownerChange = null;
        });
    await ownerChange;
  }
  const {alertOwnerId, isAlertOwnerReady} = getState().notificationAlerts || {};
  return isAlertOwnerReady && alertOwnerId
    ? alertOwnerId
    : getMasterClientId(getState());
};

/** Runs `write(userId)`; one under the install id holds the move back. */
const writeAlert = async (thunkAPI, write) => {
  const userId = await resolveAlertUserId(thunkAPI);
  const request = write(userId);
  if (userId !== getMasterClientId(thunkAPI.getState())) {
    return request;
  }
  installIdWrites.add(request);
  try {
    return await request;
  } finally {
    installIdWrites.delete(request);
  }
};

/**
 * Run at app start, so installs that never open the alerts move too. Rejects
 * while they are not moved, so it is tried again (retryingTasks).
 */
export const ensureAlertOwner = createAsyncThunk(
  'notificationAlerts/ensureAlertOwner',
  async (_, thunkAPI) => {
    await resolveAlertUserId(thunkAPI);
    if (!thunkAPI.getState().notificationAlerts?.isAlertOwnerReady) {
      throw new Error('The alerts are not moved yet');
    }
  },
);

/**
 * Create a custom subscription for a single coin/wallet.
 * Payload must include all fields for the alert + backend subscription.
 */
export const createCustomAlert = createAsyncThunk(
  'notificationAlerts/createCustomAlert',
  async ({payload, oneSignalPlayerId}, thunkAPI) => {
    const {rejectWithValue} = thunkAPI;
    try {
      const result = await writeAlert(thunkAPI, userId =>
        createSubscription({
          userId,
          walletId: payload.walletId,
          oneSignalPlayerId,
          wallet: payload.wallet,
          coin: {
            symbol: payload.coinSymbol,
            chain_name: payload.chainName,
            chain_display_name: payload.chainDisplayName ?? null,
            isNative: payload.coinType !== 'token',
            decimal: payload.coinDecimal ?? 18,
            ...(payload.contractAddress
              ? {contractAddress: payload.contractAddress}
              : {}),
          },
          direction: toDirection(payload.notifyOnReceive, payload.notifyOnSend),
          minAmount: payload.minAmount ? parseFloat(payload.minAmount) : null,
        }),
      );
      return {...payload, backendId: result?.data?._id ?? null};
    } catch (err) {
      return rejectWithValue(errorMessage(err, 'Failed to create alert'));
    }
  },
);

/**
 * Update a subscription on the backend and in local state. Rejects when the
 * backend did not take it, so nothing is shown that is not true there.
 */
export const updateAlertThunk = createAsyncThunk(
  'notificationAlerts/updateAlert',
  async ({payload, oneSignalPlayerId}, thunkAPI) => {
    if (payload.backendId) {
      try {
        await writeAlert(thunkAPI, userId =>
          updateSubscription(payload.backendId, {
            // The owner's id: the backend needs it to change where an alert is
            // delivered.
            userId,
            direction: toDirection(
              payload.notifyOnReceive,
              payload.notifyOnSend,
            ),
            minAmount: payload.minAmount ? parseFloat(payload.minAmount) : null,
            ...(oneSignalPlayerId ? {oneSignalPlayerId} : {}),
          }),
        );
      } catch (err) {
        return thunkAPI.rejectWithValue(
          errorMessage(err, 'Failed to update alert'),
        );
      }
    }
    return payload;
  },
);

/**
 * Fetch all subscriptions from the backend and sync backendIds into local state.
 */
export const fetchSubscriptionsThunk = createAsyncThunk(
  'notificationAlerts/fetchSubscriptions',
  async (_, thunkAPI) => {
    const {getState, rejectWithValue} = thunkAPI;
    try {
      const userId = await resolveAlertUserId(thunkAPI);
      // The alerts the phone had when it asked. Read before the request: one
      // that is deleted meanwhile must not come back with the answer.
      const localAlerts =
        getState().notificationAlerts?.notificationAlerts ?? [];
      const localBackendIds = new Set(
        localAlerts.map(a => a.backendId).filter(Boolean),
      );
      const result = await getSubscriptionsByUser(userId);
      if (!Array.isArray(result?.data)) {
        throw new Error('The alerts could not be read');
      }
      const subs = result.data;
      // Read after it: a wallet can be hidden or deleted meanwhile.
      const wallets = selectAllWallets(getState());

      const missingAlerts = subs
        .filter(sub => !localBackendIds.has(sub._id))
        .reduce((acc, sub) => {
          const wallet = wallets.find(w => w.clientId === sub.walletId);
          // Skip hidden (locked) wallets: importing their subscriptions
          // would put their walletName back into local state, leaking them
          // in the alerts list. Once revealed, the next fetch imports them.
          if (!wallet || isWalletHiddenAndLocked(wallet)) {
            return acc;
          }
          // The server keeps `type`, not the `isNative` it was sent.
          const isNative = sub.coin.type === 'coin';
          const coin = findAlertCoin(wallet, {...sub.coin, isNative});
          acc.push({
            id: sub._id,
            backendId: sub._id,
            walletClientId: sub.walletId,
            walletId: sub.walletId,
            walletName: wallet.walletName,
            coinId: coin?._id ?? null,
            coinName: coin?.name ?? sub.coin.symbol,
            coinIcon: coin?.icon ?? null,
            coinSymbol: sub.coin.symbol,
            chainName: sub.coin.chain_name,
            chainDisplayName: sub.coin.chain_display_name || '',
            coinType: isNative ? 'coin' : 'token',
            coinDecimal: sub.coin.decimal ?? 18,
            contractAddress: sub.coin.contractAddress ?? null,
            wallet: sub.wallet,
            minAmount: sub.minAmount ?? null,
            notifyOnReceive: ['receive', 'both'].includes(sub.direction),
            notifyOnSend: ['send', 'both'].includes(sub.direction),
          });
          return acc;
        }, []);

      return {subs, missingAlerts, askedWith: [...localBackendIds]};
    } catch (err) {
      return rejectWithValue(err?.message);
    }
  },
);

/**
 * Soft-delete a subscription on the backend and remove from local state.
 * Rejects if the backend call fails, so the alert stays in local state
 * and callers can surface the failure instead of silently pretending it
 * was removed.
 */
export const deleteAlertThunk = createAsyncThunk(
  'notificationAlerts/deleteAlert',
  async ({item}, thunkAPI) => {
    const {rejectWithValue} = thunkAPI;
    if (item.backendId) {
      try {
        await deleteSubscription(item.backendId, {
          userId: await resolveAlertUserId(thunkAPI),
        });
      } catch (err) {
        return rejectWithValue(errorMessage(err, 'Failed to delete alert'));
      }
    }
    return item;
  },
);

/** Every id the alerts of this install can be under on the backend. */
export const getAlertOwnerIds = state => {
  const {alertOwnerId, isAlertOwnerReady} = state.notificationAlerts || {};
  return [
    alertOwnerId,
    isAlertOwnerReady ? null : getMasterClientId(state),
  ].filter(Boolean);
};

const deleteUnderEveryId = async (getState, filter) => {
  await Promise.allSettled([...installIdWrites]);
  const results = await Promise.all(
    getAlertOwnerIds(getState()).map(userId =>
      deleteSubscriptionsBulk({userId, ...filter}),
    ),
  );
  return results.reduce(
    (sum, result) => sum + (result?.data?.deletedCount ?? 0),
    0,
  );
};

/**
 * Deletes alerts of this install only. Until the move to the private owner id
 * is confirmed they can be under either id, so both are asked for. A move
 * meanwhile could carry them past the deletes, so none runs.
 *
 * @returns {Promise<number>} how many were deleted
 */
const deleteOwnAlerts = async (getState, filter) => {
  while (ownerChange) {
    await ownerChange;
  }
  const deletion = deleteUnderEveryId(getState, filter);
  ownerChange = deletion
    .catch(() => {})
    .finally(() => {
      ownerChange = null;
    });
  return deletion;
};

/**
 * Delete ALL of a wallet's subscriptions in one backend call (by wallet
 * clientId) instead of looping deleteAlertThunk per alert. Also removes
 * the wallet's alerts from local state on success. Used when a wallet is
 * deleted or hidden with notifications suppressed.
 */
export const deleteAlertsForWalletThunk = createAsyncThunk(
  'notificationAlerts/deleteAlertsForWallet',
  async ({walletClientId}, {getState, rejectWithValue}) => {
    if (!walletClientId) {
      return rejectWithValue('walletClientId is required');
    }
    try {
      return {
        walletClientId,
        deletedCount: await deleteOwnAlerts(getState, {
          walletId: walletClientId,
        }),
      };
    } catch (err) {
      return rejectWithValue(errorMessage(err, 'Failed to delete alerts'));
    }
  },
);

/**
 * Delete ALL of the user's subscriptions and clear local alerts. Used when
 * the whole account/wallet set is reset.
 */
export const deleteAlertsForUserThunk = createAsyncThunk(
  'notificationAlerts/deleteAlertsForUser',
  async (_, {getState, rejectWithValue}) => {
    try {
      return {deletedCount: await deleteOwnAlerts(getState)};
    } catch (err) {
      return rejectWithValue(errorMessage(err, 'Failed to delete alerts'));
    }
  },
);

const initialState = {
  notificationAlerts: [],
  // See resolveAlertUserId. Never shown or logged.
  alertOwnerId: null,
  isAlertOwnerReady: false,
};

export const notificationAlertsSlice = createSlice({
  name: 'notificationAlerts',
  initialState,
  reducers: {
    setAlertOwnerId(state, {payload}) {
      state.alertOwnerId = payload;
      state.isAlertOwnerReady = false;
    },
    setAlertOwnerReady(state) {
      state.isAlertOwnerReady = true;
    },
    addNotificationAlert(state, {payload}) {
      state.notificationAlerts.push(payload);
    },
    updateNotificationAlert(state, {payload}) {
      state.notificationAlerts = state.notificationAlerts.map(obj =>
        obj.id === payload?.id ? {...obj, ...payload} : obj,
      );
    },
    deleteNotificationAlert(state, {payload}) {
      state.notificationAlerts = state.notificationAlerts.filter(
        obj => obj.id !== payload?.id,
      );
    },
  },
  extraReducers: builder => {
    builder
      .addCase(createCustomAlert.fulfilled, (state, {payload}) => {
        // A list asked for meanwhile can have brought it already.
        state.notificationAlerts = state.notificationAlerts.filter(
          alert => !payload.backendId || alert.backendId !== payload.backendId,
        );
        state.notificationAlerts.push(payload);
      })
      .addCase(updateAlertThunk.fulfilled, (state, {payload}) => {
        state.notificationAlerts = state.notificationAlerts.map(obj =>
          obj.id === payload?.id ? {...obj, ...payload} : obj,
        );
      })
      .addCase(deleteAlertThunk.fulfilled, (state, {payload}) => {
        state.notificationAlerts = state.notificationAlerts.filter(
          obj => obj.id !== payload?.id,
        );
      })
      .addCase(deleteAlertsForWalletThunk.fulfilled, (state, {payload}) => {
        const walletClientId = payload?.walletClientId;
        state.notificationAlerts = state.notificationAlerts.filter(
          obj =>
            obj.walletClientId !== walletClientId &&
            obj.walletId !== walletClientId,
        );
      })
      .addCase(deleteAlertsForUserThunk.fulfilled, state => {
        state.notificationAlerts = [];
      })
      .addCase(fetchSubscriptionsThunk.fulfilled, (state, {payload}) => {
        const {subs, missingAlerts, askedWith} = payload;
        // One made after the question cannot be in the answer: it stays.
        const gone = new Set(askedWith);
        subs.forEach(sub => gone.delete(sub._id));
        // One row per alert: older versions could save one twice.
        const listed = new Set();
        state.notificationAlerts = [
          ...state.notificationAlerts,
          ...missingAlerts,
        ].filter(({backendId}) => {
          if (!backendId) {
            return true;
          }
          const isShown = !gone.has(backendId) && !listed.has(backendId);
          listed.add(backendId);
          return isShown;
        });
      });
  },
});

export const {
  setAlertOwnerId,
  setAlertOwnerReady,
  addNotificationAlert,
  updateNotificationAlert,
  deleteNotificationAlert,
} = notificationAlertsSlice.actions;
