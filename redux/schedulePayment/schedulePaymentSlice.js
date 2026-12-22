import {createAsyncThunk, createSlice} from '@reduxjs/toolkit';
import dayjs from 'dayjs';
import {v4} from 'uuid';
import {
  isWalletHiddenAndLocked,
  selectAllWallets,
  selectCurrentCoin,
  selectCurrentWallet,
  selectCurrentWalletClientId,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  deleteWallet,
  repairKnownBadContracts,
  resetWallet,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {resolveRecipientAddress} from 'dok-wallet-blockchain-networks/helper/recipientAddress';
import {isTokenOwnAddress} from 'dok-wallet-blockchain-networks/helper/tokenRecipient';
import {repairScheduledPaymentsContracts} from 'dok-wallet-blockchain-networks/helper/contractRepairs';
import {
  getCustomRPCWithData,
  selectAllCustomRpc,
} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSelectors';
import {
  requestLocalNotificationPermission,
  cancelDisplayedRemindersForPayment,
  createScheduledPaymentNotification,
  getPaymentIdsWithDisplayedReminders,
  reconcileScheduledPaymentNotifications,
} from 'utils/scheduledPaymentNotifications';
import {
  SCHEDULED_DATE_FORMAT,
  buildRecurrence,
  computeOccurrences,
  getPaidScheduleChange,
  isScheduledPaymentStale,
} from 'utils/scheduleRecurrence';

export const submitScheduledPayment = createAsyncThunk(
  'schedulePayment/submit',
  async ({values, editingPayment}, {dispatch, getState, rejectWithValue}) => {
    const state = getState();
    const currentCoin = selectCurrentCoin(state);
    const currentWallet = selectCurrentWallet(state);
    const allCustomRPC = selectAllCustomRpc(state);
    const walletClientId = selectCurrentWalletClientId(state);
    const isEditMode = !!editingPayment?.id;

    const scheduledAt = dayjs(
      values.scheduledDate,
      SCHEDULED_DATE_FORMAT,
      true,
    ).valueOf();
    const chainName = isEditMode
      ? editingPayment.chain
      : currentCoin?.chain_name;
    const memo = values.memo?.trim() || '';

    // The screen already validates the recipient for immediate feedback, but
    // a scheduled payment is built and broadcast later with no user in the
    // loop, so re-check here as a safety net. An address that's malformed
    // for this chain (e.g. wrong-length/format) can otherwise still get
    // SCALE/RLP-encoded into a transaction and blow up fee estimation with a
    // cryptic decode error when the reminder fires.
    const {resolvedAddress: recipientAddress} = await resolveRecipientAddress({
      chain_name: chainName,
      phrase: currentWallet?.phrase,
      customRPC: getCustomRPCWithData(
        allCustomRPC,
        chainName,
        currentWallet?.clientId,
      ),
      address: values.toAddress,
    });
    // A token payment to the token itself would be refused on the day it is
    // due (helper/tokenRecipient), so it is not scheduled.
    const contractAddress = isEditMode
      ? editingPayment.asset?.contractAddress
      : currentCoin?.contractAddress;
    if (
      !recipientAddress ||
      isTokenOwnAddress({contractAddress, to: recipientAddress})
    ) {
      return rejectWithValue({type: 'invalidAddress'});
    }

    const recurrence = buildRecurrence(values);
    const occurrences = computeOccurrences({scheduledAt, recurrence});
    const id = isEditMode ? editingPayment.id : v4();
    const asset = isEditMode
      ? editingPayment.asset
      : {
          symbol: currentCoin?.symbol,
          contractAddress: currentCoin?.contractAddress,
          decimals: currentCoin?.decimal,
        };

    // Reminders are the only way a scheduled payment gets acted on — don't
    // create/update the schedule at all if we can't notify the user.
    const {granted, blocked} = await requestLocalNotificationPermission();
    if (!granted) {
      return rejectWithValue({type: 'notificationBlocked', blocked});
    }

    // The reminder is the only thing that ever acts on a scheduled payment,
    // so it must exist before the schedule itself is persisted (or an
    // existing one replaced) — otherwise a failed/blocked reminder either
    // creates a payment that will never fire, or (on edit) destroys the
    // still-working previous reminder in exchange for nothing. The OS holds
    // only so many pending notifications; crossing that limit is refused
    // here, before anything is stored, with the numbers the user needs.
    let reminder;
    try {
      reminder = await createScheduledPaymentNotification(
        {
          id,
          asset,
          recipientAddress,
          amount: values.amount,
          scheduledAt,
          recurrence,
          walletClientId,
          // Occurrences already paid get no reminder.
          ...(isEditMode && editingPayment.paidThrough
            ? {paidThrough: editingPayment.paidThrough}
            : {}),
        },
        getState,
      );
    } catch (e) {
      return rejectWithValue({type: 'reminderFailed'});
    }
    if (reminder?.limitExceeded) {
      return rejectWithValue({
        type: 'reminderLimitExceeded',
        ...reminder.limitExceeded,
      });
    }
    if (!reminder?.scheduled) {
      return rejectWithValue({type: 'reminderFailed'});
    }

    // The awaits above can outlive the wallet: a resetWallet (ModalReset,
    // login lockout) or deleteWallet in the meantime has already dropped its
    // schedule, and persisting now would resurrect a payment for a wallet
    // that no longer exists. The reminder just armed is then an orphan —
    // reconcile against the fresh state cancels it.
    const liveWallet = (selectAllWallets(getState()) || []).find(
      wallet => wallet?.clientId === walletClientId,
    );
    if (!liveWallet) {
      await reconcileScheduledPaymentNotifications(getState);
      return rejectWithValue({type: 'walletGone'});
    }

    if (isEditMode) {
      dispatch(
        updateScheduledPayment({
          id,
          walletClientId,
          changes: {
            recipientAddress,
            amount: values.amount,
            memo,
            scheduledAt,
            recurrence,
          },
        }),
      );
    } else {
      // The coin's contract can change during the awaits above (an unlock runs
      // repairKnownBadContracts): store the contract the coin has now, or the
      // payment would no longer match its coin (chain|symbol|contractAddress).
      const liveCoin = liveWallet.coins?.find(
        coin => coin?._id === currentCoin?._id,
      );
      dispatch(
        addScheduledPayment({
          id,
          walletClientId,
          chain: currentCoin?.chain_name,
          asset: {
            ...asset,
            contractAddress: liveCoin
              ? liveCoin.contractAddress
              : asset.contractAddress,
          },
          senderAddress: currentCoin?.address,
          recipientAddress,
          amount: values.amount,
          memo,
          scheduledAt,
          recurrence,
        }),
      );
    }

    return {occurrences};
  },
);

// Scheduled payments have no persisted status: a payment is "active" for
// exactly as long as it has an upcoming occurrence. A one-time payment
// whose time has passed, or a repeating series that has run out, has no
// live reminder and nothing left to show, so it is deleted outright.
// Runs across every wallet (hidden ones included — their expired payments
// are just as dead). The reminder reconcile afterwards cancels their
// triggers and refills freed slots for other payments. `keepIds` protects a payment whose
// reminder was just tapped but not yet handled (the tap is processed after
// unlock): a fired one-time reminder is by definition past due, and its
// payment must survive until the handler has prefilled the transfer.
//
// Deletion is keyed on isScheduledPaymentStale, NOT isScheduledPaymentExpired:
// a payment is expired from the millisecond its reminder fires, and deleting
// it then is what left a tapped notification with nothing to prefill. A
// payment's real end of life is the user acting on it - its send gets a
// transaction hash (completeScheduledPayment), or the user deletes it -
// and this thunk is only the backstop that stops ignored ones accumulating
// forever.
export const pruneExpiredScheduledPayments = createAsyncThunk(
  'schedulePayment/pruneExpired',
  async ({keepIds} = {}, {dispatch, getState}) => {
    const now = Date.now();
    const keep = new Set((keepIds || []).filter(Boolean));
    // Belt and braces alongside the staleness rule: a reminder still in the
    // tray has not been acted on yet.
    try {
      (await getPaymentIdsWithDisplayedReminders()).forEach(id => keep.add(id));
    } catch (e) {
      console.warn('Scheduled payment prune could not read the tray', e);
    }
    const scheduledPayments =
      getState().schedulePayment?.scheduledPayments || {};
    const stale = [];
    Object.entries(scheduledPayments).forEach(([walletClientId, list]) => {
      (Array.isArray(list) ? list : []).forEach(item => {
        if (
          item?.id &&
          !keep.has(item.id) &&
          isScheduledPaymentStale(item, now)
        ) {
          stale.push({id: item.id, walletClientId});
        }
      });
    });
    if (!stale.length) {
      return [];
    }
    stale.forEach(entry => dispatch(removeScheduledPayment(entry)));
    await reconcileScheduledPaymentNotifications(getState);
    return stale.map(entry => entry.id);
  },
);

// Called by Transfer as soon as the send of a scheduled payment ("Send now"
// or its reminder) has a transaction hash, before the confirmation wait. A
// send whose answer was lost (`maybeSent`) counts too: offering the payment
// again could pay it twice. A one-time payment is then removed; a repeating
// one is marked paid up to the occurrence the transfer was opened for, so
// that occurrence is not reminded again, and is removed once nothing is left.
// A dropped or failed send (sendFunds status 1) changes nothing; as when the
// user backs out of Transfer, the payment and its reminders stay. Returns
// what reopenScheduledPayment needs to undo it.
export const completeScheduledPayment = createAsyncThunk(
  'schedulePayment/complete',
  async ({id, occurrenceAt, sendResult} = {}, {dispatch, getState}) => {
    if (
      (!sendResult?.tx_hash && !sendResult?.maybeSent) ||
      sendResult?.status === 1
    ) {
      return null;
    }
    const scheduledPayments =
      getState().schedulePayment?.scheduledPayments || {};
    let walletClientId = null;
    let payment = null;
    Object.entries(scheduledPayments).forEach(([clientId, list]) => {
      const found = (Array.isArray(list) ? list : []).find(
        item => id && item?.id === id,
      );
      if (found && !payment) {
        walletClientId = clientId;
        payment = found;
      }
    });
    const change = getPaidScheduleChange(payment, occurrenceAt);
    if (!change) {
      return null;
    }
    if (change.remove) {
      dispatch(removeScheduledPayment({id, walletClientId}));
    } else {
      dispatch(
        updateScheduledPayment({
          id,
          walletClientId,
          changes: {paidThrough: change.paidThrough},
        }),
      );
    }
    // Reminder clean-up runs again at start and on foreground; a failure here
    // must not lose what reopenScheduledPayment needs to undo the change.
    try {
      await cancelDisplayedRemindersForPayment(id);
      await reconcileScheduledPaymentNotifications(getState);
    } catch (e) {
      console.warn('Scheduled payment reminders not updated', e?.message);
    }
    return {walletClientId, payment, change};
  },
);

// Undoes completeScheduledPayment (`completed` is its result) when the send
// it counted turns out dropped or failed: a removed payment comes back, a
// repeating one goes back to the occurrence it had paid before. A payment
// the user deleted or changed since is left as it is.
export const reopenScheduledPayment = createAsyncThunk(
  'schedulePayment/reopen',
  async ({completed} = {}, {dispatch, getState}) => {
    const {walletClientId, payment, change} = completed || {};
    if (!walletClientId || !payment?.id || !change) {
      return false;
    }
    // A reset or delete during the send has dropped the wallet's payments, and
    // so has hiding it with "Delete schedule notifications": nothing is put
    // back for a wallet that is gone or hidden that way.
    const wallet = (selectAllWallets(getState()) || []).find(
      item => item?.clientId === walletClientId,
    );
    if (
      !wallet ||
      (isWalletHiddenAndLocked(wallet) &&
        wallet.hideSettings?.deleteScheduleNotification)
    ) {
      return false;
    }
    const current = (
      getState().schedulePayment?.scheduledPayments?.[walletClientId] || []
    ).find(item => item?.id === payment.id);
    if (change.remove && !current) {
      dispatch(addScheduledPayment({...payment, walletClientId}));
      // The add takes a new payment's fields only: give a series back the
      // occurrences it had paid before, or they would come due again.
      if (payment.paidThrough != null) {
        dispatch(
          updateScheduledPayment({
            id: payment.id,
            walletClientId,
            changes: {paidThrough: payment.paidThrough},
          }),
        );
      }
    } else if (!change.remove && current?.paidThrough === change.paidThrough) {
      dispatch(
        updateScheduledPayment({
          id: payment.id,
          walletClientId,
          changes: {paidThrough: payment.paidThrough},
        }),
      );
    } else {
      return false;
    }
    await reconcileScheduledPaymentNotifications(getState);
    return true;
  },
);

// "Delete schedule notifications" on a hidden wallet means the payments
// themselves go, not just their reminders: a payment with no reminder would
// otherwise sit in the list forever without ever firing. Removes every
// payment of the wallet from redux, then reconciles notifee triggers.
export const deleteScheduledPaymentsForWallet = createAsyncThunk(
  'schedulePayment/deleteForWallet',
  async ({walletClientId}, {dispatch, getState}) => {
    if (!walletClientId) {
      return [];
    }
    const ids = (
      getState().schedulePayment?.scheduledPayments?.[walletClientId] || []
    )
      .map(item => item?.id)
      .filter(Boolean);
    dispatch(removeScheduledPaymentsForWallet({walletClientId}));
    await reconcileScheduledPaymentNotifications(getState);
    return ids;
  },
);

// Wallets can go from revealed to hidden+locked outside of HideWallet's own
// Save flow - app relaunch (RELAUNCH relock, forced back on by the
// persist-rehydrate transform) and backgrounding (BACKGROUND relock). A
// payment scheduled while the wallet was revealed would survive those, so
// apply the wallet's "Delete schedule notifications" setting again here.
export const deleteHiddenWalletsScheduledPayments = createAsyncThunk(
  'schedulePayment/deleteForHiddenWallets',
  async (_, {dispatch, getState}) => {
    const state = getState();
    const scheduledPayments = state.schedulePayment?.scheduledPayments || {};
    const walletClientIds = (selectAllWallets(state) || [])
      .filter(
        wallet =>
          isWalletHiddenAndLocked(wallet) &&
          wallet?.hideSettings?.deleteScheduleNotification &&
          (scheduledPayments[wallet.clientId] || []).length > 0,
      )
      .map(wallet => wallet.clientId);
    await Promise.all(
      walletClientIds.map(walletClientId =>
        dispatch(deleteScheduledPaymentsForWallet({walletClientId})),
      ),
    );
    return walletClientIds;
  },
);

// Make notifee's pending triggers match redux (see
// reconcileScheduledPaymentNotifications). Dispatched from the UI and the
// notification provider whenever the desired set may have changed.
export const syncScheduledPaymentNotifications = createAsyncThunk(
  'schedulePayment/syncNotifications',
  async (_, {getState}) => {
    await reconcileScheduledPaymentNotifications(getState);
  },
);

export const schedulePaymentSlice = createSlice({
  name: 'schedulePayment',
  initialState: {
    isSubmitting: false,
    pendingSubmitCount: 0,
    scheduledPayments: {},
  },
  reducers: {
    addScheduledPayment(state, {payload}) {
      const clientId = payload?.walletClientId;
      if (!clientId) {
        console.warn('walletClientId is required to add scheduled payment');
        return;
      }
      const previousScheduledPayments = Array.isArray(
        state.scheduledPayments[clientId],
      )
        ? state.scheduledPayments[clientId]
        : [];
      if (
        payload?.id &&
        previousScheduledPayments.some(item => item?.id === payload.id)
      ) {
        console.warn('scheduled payment with this id already exists');
        return;
      }
      const now = Date.now();
      state.scheduledPayments[clientId] = [
        ...previousScheduledPayments,
        {
          id: payload?.id || v4(),
          chain: payload?.chain,
          asset: payload?.asset,
          senderAddress: payload?.senderAddress,
          recipientAddress: payload?.recipientAddress,
          amount: payload?.amount,
          memo: payload?.memo || '',
          scheduledAt: payload?.scheduledAt,
          recurrence: payload?.recurrence,
          createdAt: now,
          updatedAt: now,
        },
      ];
    },
    updateScheduledPayment(state, {payload}) {
      if (!payload?.id) {
        console.warn('id payload is required for update scheduled payment');
        return;
      }
      const clientId = payload?.walletClientId;
      if (!clientId) {
        console.warn('walletClientId is required to update scheduled payment');
        return;
      }
      const previousScheduledPayments = Array.isArray(
        state.scheduledPayments[clientId],
      )
        ? state.scheduledPayments[clientId]
        : [];
      state.scheduledPayments[clientId] = previousScheduledPayments.map(item =>
        item?.id === payload?.id
          ? {...item, ...payload?.changes, id: item.id, updatedAt: Date.now()}
          : item,
      );
    },
    removeScheduledPaymentsForWallet(state, {payload}) {
      const clientId = payload?.walletClientId;
      if (!clientId) {
        console.warn(
          'walletClientId is required to remove scheduled payments for wallet',
        );
        return;
      }
      delete state.scheduledPayments[clientId];
    },
    removeScheduledPayment(state, {payload}) {
      if (!payload?.id) {
        console.warn('id payload is required for remove scheduled payment');
        return;
      }
      const clientId = payload?.walletClientId;
      if (!clientId) {
        console.warn('walletClientId is required to remove scheduled payment');
        return;
      }
      const previousScheduledPayments = Array.isArray(
        state.scheduledPayments[clientId],
      )
        ? state.scheduledPayments[clientId]
        : [];
      state.scheduledPayments[clientId] = previousScheduledPayments.filter(
        item => item?.id !== payload?.id,
      );
    },
  },
  extraReducers: builder => {
    builder
      .addCase(submitScheduledPayment.pending, state => {
        state.pendingSubmitCount += 1;
        state.isSubmitting = true;
      })
      .addCase(submitScheduledPayment.fulfilled, state => {
        state.pendingSubmitCount = Math.max(0, state.pendingSubmitCount - 1);
        state.isSubmitting = state.pendingSubmitCount > 0;
      })
      .addCase(submitScheduledPayment.rejected, state => {
        state.pendingSubmitCount = Math.max(0, state.pendingSubmitCount - 1);
        state.isSubmitting = state.pendingSubmitCount > 0;
      })
      .addCase(deleteWallet, (state, action) => {
        delete state.scheduledPayments[action.payload];
      })
      .addCase(repairKnownBadContracts, state => {
        // Keep scheduled payments matched to their coin when the coin's
        // tampered contract address is repaired (helper/contractRepairs.js).
        repairScheduledPaymentsContracts(state.scheduledPayments);
      })
      .addCase(resetWallet, state => {
        state.scheduledPayments = {};
        // An in-flight submit belongs to the wallet that was just wiped; its
        // settle handlers floor at 0, so clearing here can't go negative.
        state.pendingSubmitCount = 0;
        state.isSubmitting = false;
      });
  },
});

export const {
  addScheduledPayment,
  updateScheduledPayment,
  removeScheduledPayment,
  removeScheduledPaymentsForWallet,
} = schedulePaymentSlice.actions;

export default schedulePaymentSlice.reducer;
