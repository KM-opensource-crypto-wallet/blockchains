import dayjs from 'dayjs';
import {combineReducers, configureStore} from '@reduxjs/toolkit';
import {
  walletsSlice,
  repairKnownBadContracts,
  resetWallet,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {
  schedulePaymentSlice,
  addScheduledPayment,
  completeScheduledPayment,
  pruneExpiredScheduledPayments,
  reopenScheduledPayment,
  submitScheduledPayment,
  updateScheduledPayment,
} from 'dok-wallet-blockchain-networks/redux/schedulePayment/schedulePaymentSlice';
import {selectActiveScheduledPaymentsForCurrentWallet} from 'dok-wallet-blockchain-networks/redux/schedulePayment/schedulePaymentSelectors';
import {resolveRecipientAddress} from 'dok-wallet-blockchain-networks/helper/recipientAddress';
import {
  cancelDisplayedRemindersForPayment,
  getPaymentIdsWithDisplayedReminders,
  reconcileScheduledPaymentNotifications,
} from 'utils/scheduledPaymentNotifications';
import {REPEAT_TYPE, SCHEDULED_DATE_FORMAT} from 'utils/scheduleRecurrence';

// walletsSlice pulls in every chain implementation; keep them out (same
// mocks as walletSlice.test.js).
jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
  getHashString: jest.fn(),
}));
jest.mock('myWallet/wallet.service', () => ({
  addCustomDeriveAddressToWallet: jest.fn(),
  addDeriveAddresses: jest.fn(),
  generateMnemonics: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchCoinByChainAPI: jest.fn(),
  fetchCurrenciesAPI: jest.fn(),
  registerUserAPI: jest.fn(() => Promise.resolve()),
  reportExchangeTransactionHash: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));

// The submit thunk awaits these; each is controlled per test.
jest.mock('dok-wallet-blockchain-networks/helper/recipientAddress', () => ({
  resolveRecipientAddress: jest.fn(),
}));
jest.mock('utils/scheduledPaymentNotifications', () => ({
  requestLocalNotificationPermission: jest.fn(() =>
    Promise.resolve({granted: true, blocked: false}),
  ),
  createScheduledPaymentNotification: jest.fn(() =>
    Promise.resolve({scheduled: true, blocked: false}),
  ),
  reconcileScheduledPaymentNotifications: jest.fn(() =>
    Promise.resolve({armedForInclude: 0, cancelled: 0}),
  ),
  getPaymentIdsWithDisplayedReminders: jest.fn(() =>
    Promise.resolve(new Set()),
  ),
  cancelDisplayedRemindersForPayment: jest.fn(() => Promise.resolve()),
}));

const WALLET = {
  clientId: 'c1',
  walletName: 'Main',
  phrase: 'x',
  coins: [],
};

const makeStore = (wallet = WALLET) =>
  configureStore({
    reducer: combineReducers({
      wallets: walletsSlice.reducer,
      schedulePayment: schedulePaymentSlice.reducer,
      customRpc: (state = {customRpcList: {}}) => state,
    }),
    preloadedState: {
      wallets: {allWallets: [wallet], currentWalletClientId: wallet.clientId},
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware({serializableCheck: false, immutableCheck: false}),
  });

const values = {
  toAddress: 'recipient',
  amount: '1',
  memo: '',
  scheduledDate: dayjs().add(1, 'day').format(SCHEDULED_DATE_FORMAT),
  repeatType: REPEAT_TYPE.NONE,
};

// A promise the test resolves by hand, to hold the thunk mid-flight.
const deferred = () => {
  let resolve;
  const promise = new Promise(r => {
    resolve = r;
  });
  return {promise, resolve};
};

describe('submitScheduledPayment', () => {
  beforeEach(() => {
    reconcileScheduledPaymentNotifications.mockClear();
  });

  it('persists the payment for the current wallet', async () => {
    resolveRecipientAddress.mockResolvedValue({resolvedAddress: 'recipient'});
    const store = makeStore();
    const result = await store.dispatch(submitScheduledPayment({values}));
    expect(result.type).toBe(submitScheduledPayment.fulfilled.type);
    const {schedulePayment} = store.getState();
    expect(schedulePayment.scheduledPayments.c1).toHaveLength(1);
    expect(schedulePayment.isSubmitting).toBe(false);
    expect(schedulePayment.pendingSubmitCount).toBe(0);
  });

  it('drops a submit that resetWallet overtook and cancels its reminder', async () => {
    const gate = deferred();
    resolveRecipientAddress.mockReturnValue(gate.promise);
    const store = makeStore();

    const pending = store.dispatch(submitScheduledPayment({values}));
    expect(store.getState().schedulePayment.isSubmitting).toBe(true);

    store.dispatch(resetWallet());
    expect(store.getState().schedulePayment).toMatchObject({
      scheduledPayments: {},
      isSubmitting: false,
      pendingSubmitCount: 0,
    });

    gate.resolve({resolvedAddress: 'recipient'});
    const result = await pending;
    expect(result.type).toBe(submitScheduledPayment.rejected.type);
    expect(result.payload).toEqual({type: 'walletGone'});
    expect(store.getState().schedulePayment).toMatchObject({
      scheduledPayments: {},
      isSubmitting: false,
      pendingSubmitCount: 0,
    });
    expect(reconcileScheduledPaymentNotifications).toHaveBeenCalledTimes(1);
  });

  it('stores the contract the coin has after a repair that ran mid-submit', async () => {
    const BAD = '0x1796F4516d6e70bfCC8CEF9d40251F590ff4810b';
    const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
    const usdtWallet = {
      ...WALLET,
      selectedCoin: 'usdt',
      coins: [
        {
          _id: 'usdt',
          type: 'token',
          chain_name: 'ethereum',
          symbol: 'USDT',
          decimal: 6,
          contractAddress: BAD,
          address: '0xsender',
        },
      ],
    };
    const gate = deferred();
    resolveRecipientAddress.mockReturnValue(gate.promise);
    const store = makeStore(usdtWallet);

    const pending = store.dispatch(submitScheduledPayment({values}));
    // An unlock repairs the coin while the submit is still awaiting.
    store.dispatch(repairKnownBadContracts());
    gate.resolve({resolvedAddress: 'recipient'});
    const result = await pending;

    expect(result.type).toBe(submitScheduledPayment.fulfilled.type);
    const [payment] = store.getState().schedulePayment.scheduledPayments.c1;
    expect(payment.asset).toEqual({
      symbol: 'USDT',
      contractAddress: USDT,
      decimals: 6,
    });
  });

  // It would only be refused on the day it is due.
  it('refuses a token payment to the token itself', async () => {
    const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
    const store = makeStore({
      ...WALLET,
      selectedCoin: 'usdt',
      coins: [
        {
          _id: 'usdt',
          type: 'token',
          chain_name: 'ethereum',
          symbol: 'USDT',
          decimal: 6,
          contractAddress: USDT,
          address: '0xsender',
        },
      ],
    });
    resolveRecipientAddress.mockResolvedValue({
      resolvedAddress: USDT.toLowerCase(),
    });
    const result = await store.dispatch(submitScheduledPayment({values}));
    expect(result.type).toBe(submitScheduledPayment.rejected.type);
    expect(result.payload).toEqual({type: 'invalidAddress'});
    expect(store.getState().schedulePayment.scheduledPayments).toEqual({});
  });
});

describe('pruneExpiredScheduledPayments', () => {
  // A one-time payment is "expired" from the instant its reminder fires, so
  // every one of these is the state the app is in the moment a reminder lands.
  const firedOneTime = {
    id: 'p-fired',
    chain: 'ethereum',
    asset: {symbol: 'ETH'},
    recipientAddress: 'recipient',
    amount: '1',
    scheduledAt: dayjs().subtract(5, 'minute').valueOf(),
    recurrence: {type: REPEAT_TYPE.NONE},
  };
  const upcomingOneTime = {
    ...firedOneTime,
    id: 'p-upcoming',
    scheduledAt: dayjs().add(1, 'day').valueOf(),
  };
  const staleOneTime = {
    ...firedOneTime,
    id: 'p-stale',
    scheduledAt: dayjs().subtract(31, 'day').valueOf(),
  };
  const runningSeries = {
    ...firedOneTime,
    id: 'p-series',
    scheduledAt: dayjs().subtract(1, 'day').valueOf(),
    recurrence: {type: REPEAT_TYPE.DAILY, interval: 1},
  };

  const storeWith = (...payments) => {
    const store = makeStore();
    payments.forEach(payment =>
      store.dispatch(
        addScheduledPayment({...payment, walletClientId: WALLET.clientId}),
      ),
    );
    return store;
  };

  const idsIn = store =>
    (store.getState().schedulePayment.scheduledPayments[WALLET.clientId] || [])
      .map(item => item.id)
      .sort();

  beforeEach(() => {
    reconcileScheduledPaymentNotifications.mockClear();
    getPaymentIdsWithDisplayedReminders.mockReset();
    getPaymentIdsWithDisplayedReminders.mockResolvedValue(new Set());
  });

  // The regression test for the reported bug: nothing in the tray, nothing in
  // keepIds, and the payment must still be there for the tap that follows.
  it('keeps a just-fired payment with an empty tray and no keepIds', async () => {
    const store = storeWith(firedOneTime, upcomingOneTime);
    await store.dispatch(pruneExpiredScheduledPayments());
    expect(idsIn(store)).toEqual(['p-fired', 'p-upcoming']);
    expect(reconcileScheduledPaymentNotifications).not.toHaveBeenCalled();
  });

  it('deletes a payment left untouched past the staleness cutoff', async () => {
    const store = storeWith(staleOneTime, firedOneTime, upcomingOneTime);
    await store.dispatch(pruneExpiredScheduledPayments());
    expect(idsIn(store)).toEqual(['p-fired', 'p-upcoming']);
    expect(reconcileScheduledPaymentNotifications).toHaveBeenCalledTimes(1);
  });

  it('keeps a stale payment whose reminder is somehow still displayed', async () => {
    getPaymentIdsWithDisplayedReminders.mockResolvedValue(new Set(['p-stale']));
    const store = storeWith(staleOneTime);
    await store.dispatch(pruneExpiredScheduledPayments());
    expect(idsIn(store)).toEqual(['p-stale']);
  });

  it('keeps a stale payment named in keepIds', async () => {
    const store = storeWith(staleOneTime);
    await store.dispatch(pruneExpiredScheduledPayments({keepIds: ['p-stale']}));
    expect(idsIn(store)).toEqual(['p-stale']);
  });

  // The tray is a secondary guard now, so losing it must not stop cleanup.
  it('still prunes stale payments when the tray cannot be read', async () => {
    getPaymentIdsWithDisplayedReminders.mockRejectedValue(
      new Error('no permission'),
    );
    const store = storeWith(staleOneTime, firedOneTime);
    await store.dispatch(pruneExpiredScheduledPayments());
    expect(idsIn(store)).toEqual(['p-fired']);
  });

  it('never touches an upcoming payment or a series mid-run', async () => {
    const store = storeWith(upcomingOneTime, runningSeries);
    await store.dispatch(pruneExpiredScheduledPayments());
    expect(idsIn(store)).toEqual(['p-series', 'p-upcoming']);
  });
});

// "Send now" and a reminder tap open Transfer; the payment is removed, or a
// repeating one moves on, only once the send has a transaction hash.
describe('completeScheduledPayment', () => {
  const oneTime = {
    id: 'p-once',
    chain: 'ethereum',
    asset: {symbol: 'ETH'},
    recipientAddress: 'recipient',
    amount: '1',
    scheduledAt: dayjs().add(1, 'day').valueOf(),
    recurrence: {type: REPEAT_TYPE.NONE},
  };
  const series = {
    ...oneTime,
    id: 'p-series',
    scheduledAt: dayjs().add(1, 'hour').valueOf(),
    recurrence: {type: REPEAT_TYPE.DAILY, interval: 1},
  };

  const storeWith = (...payments) => {
    const store = makeStore();
    payments.forEach(payment =>
      store.dispatch(
        addScheduledPayment({...payment, walletClientId: WALLET.clientId}),
      ),
    );
    return store;
  };
  const stored = (store, id) =>
    store
      .getState()
      .schedulePayment.scheduledPayments[WALLET.clientId].find(
        item => item.id === id,
      );

  // sendFunds' answer for a confirmed send.
  const SENT = {tx_hash: '0xsent', status: 3};

  beforeEach(() => {
    reconcileScheduledPaymentNotifications.mockClear();
    cancelDisplayedRemindersForPayment.mockClear();
  });

  it('removes a one-time payment paid early, so its reminder never comes', async () => {
    const store = storeWith(oneTime, series);
    await store.dispatch(
      completeScheduledPayment({
        id: oneTime.id,
        occurrenceAt: oneTime.scheduledAt,
        sendResult: SENT,
      }),
    );
    expect(stored(store, oneTime.id)).toBeUndefined();
    expect(stored(store, series.id)).toBeDefined();
    expect(cancelDisplayedRemindersForPayment).toHaveBeenCalledWith(oneTime.id);
    expect(reconcileScheduledPaymentNotifications).toHaveBeenCalled();
  });

  it('moves a repeating payment past the occurrence it paid', async () => {
    const store = storeWith(series);
    await store.dispatch(
      completeScheduledPayment({
        id: series.id,
        occurrenceAt: series.scheduledAt,
        sendResult: SENT,
      }),
    );
    expect(stored(store, series.id).paidThrough).toBe(series.scheduledAt);
    expect(reconcileScheduledPaymentNotifications).toHaveBeenCalled();
  });

  it('changes nothing for a payment that is gone', async () => {
    const store = storeWith(series);
    await store.dispatch(
      completeScheduledPayment({
        id: 'missing',
        occurrenceAt: Date.now(),
        sendResult: SENT,
      }),
    );
    expect(stored(store, series.id).paidThrough).toBeUndefined();
    expect(reconcileScheduledPaymentNotifications).not.toHaveBeenCalled();
  });

  it('keeps the payment when the send has no hash, or was dropped or failed', async () => {
    const store = storeWith(oneTime, series);
    for (const sendResult of [
      undefined,
      {tx_hash: '', status: 1},
      {tx_hash: '0xdropped', status: 1},
    ]) {
      await store.dispatch(
        completeScheduledPayment({
          id: oneTime.id,
          occurrenceAt: oneTime.scheduledAt,
          sendResult,
        }),
      );
      await store.dispatch(
        completeScheduledPayment({
          id: series.id,
          occurrenceAt: series.scheduledAt,
          sendResult,
        }),
      );
    }
    expect(stored(store, oneTime.id)).toBeDefined();
    expect(stored(store, series.id).paidThrough).toBeUndefined();
    expect(cancelDisplayedRemindersForPayment).not.toHaveBeenCalled();
  });

  it('counts a send still waiting for confirmation as sent', async () => {
    const store = storeWith(oneTime);
    await store.dispatch(
      completeScheduledPayment({
        id: oneTime.id,
        occurrenceAt: oneTime.scheduledAt,
        sendResult: {tx_hash: '0xpending', status: 2},
      }),
    );
    expect(stored(store, oneTime.id)).toBeUndefined();
  });

  // Not knowing whether it went, the payment is not offered again: paying
  // twice is worse than a reminder the user can set up again.
  it('counts a payment that may have been sent as sent', async () => {
    const store = storeWith(oneTime);
    await store.dispatch(
      completeScheduledPayment({
        id: oneTime.id,
        occurrenceAt: oneTime.scheduledAt,
        sendResult: {tx_hash: '', maybeSent: true},
      }),
    );
    expect(stored(store, oneTime.id)).toBeUndefined();
  });

  // Reminder clean-up is housekeeping (it runs again at start and
  // foreground): when it fails, the caller still gets what it needs to undo
  // the change if the send turns out dropped.
  it('still returns the change when the reminder clean-up fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const store = storeWith(oneTime, series);
    cancelDisplayedRemindersForPayment.mockRejectedValueOnce(
      new Error('notifee unavailable'),
    );
    const once = await store.dispatch(
      completeScheduledPayment({
        id: oneTime.id,
        occurrenceAt: oneTime.scheduledAt,
        sendResult: SENT,
      }),
    );
    reconcileScheduledPaymentNotifications.mockRejectedValueOnce(
      new Error('notifee unavailable'),
    );
    const repeating = await store.dispatch(
      completeScheduledPayment({
        id: series.id,
        occurrenceAt: series.scheduledAt,
        sendResult: SENT,
      }),
    );
    console.warn.mockRestore();
    expect(once.payload).toEqual(
      expect.objectContaining({change: {remove: true}}),
    );
    expect(repeating.payload).toEqual(
      expect.objectContaining({change: {paidThrough: series.scheduledAt}}),
    );
    await store.dispatch(reopenScheduledPayment({completed: once.payload}));
    expect(stored(store, oneTime.id)).toBeDefined();
  });
});

// The payment counts as paid once its send has a hash, before the
// confirmation wait; a send that then turns out dropped or failed reopens it.
describe('reopenScheduledPayment', () => {
  const oneTime = {
    id: 'p-once',
    chain: 'ethereum',
    asset: {symbol: 'ETH'},
    recipientAddress: 'recipient',
    amount: '1',
    memo: '',
    scheduledAt: dayjs().add(1, 'day').valueOf(),
    recurrence: {type: REPEAT_TYPE.NONE},
  };
  const series = {
    ...oneTime,
    id: 'p-series',
    scheduledAt: dayjs().add(1, 'hour').valueOf(),
    recurrence: {type: REPEAT_TYPE.DAILY, interval: 1},
  };
  const SENT = {tx_hash: '0xsent'};

  const storeWith = (...payments) => {
    const store = makeStore();
    payments.forEach(payment =>
      store.dispatch(
        addScheduledPayment({...payment, walletClientId: WALLET.clientId}),
      ),
    );
    return store;
  };
  const stored = (store, id) =>
    store
      .getState()
      .schedulePayment.scheduledPayments[WALLET.clientId].find(
        item => item.id === id,
      );
  const complete = async (store, payment) =>
    (
      await store.dispatch(
        completeScheduledPayment({
          id: payment.id,
          occurrenceAt: payment.scheduledAt,
          sendResult: SENT,
        }),
      )
    ).payload;

  beforeEach(() => {
    reconcileScheduledPaymentNotifications.mockClear();
  });

  // Paying a series' last occurrence removes it; undoing that must keep the
  // occurrences paid before, or they would be shown and reminded again.
  it('puts back a removed series with the occurrences paid before', async () => {
    const store = storeWith();
    const paidThrough = series.scheduledAt;
    await store.dispatch(
      reopenScheduledPayment({
        completed: {
          walletClientId: WALLET.clientId,
          payment: {...series, paidThrough},
          change: {remove: true},
        },
      }),
    );
    expect(stored(store, series.id)).toEqual(
      expect.objectContaining({id: series.id, paidThrough}),
    );
  });

  it('puts back a one-time payment', async () => {
    const store = storeWith(oneTime);
    const completed = await complete(store, oneTime);
    expect(stored(store, oneTime.id)).toBeUndefined();
    reconcileScheduledPaymentNotifications.mockClear();
    await store.dispatch(reopenScheduledPayment({completed}));
    expect(stored(store, oneTime.id)).toEqual(
      expect.objectContaining({...oneTime}),
    );
    expect(reconcileScheduledPaymentNotifications).toHaveBeenCalled();
  });

  it('moves a repeating payment back to the occurrence it paid', async () => {
    const store = storeWith(series);
    const completed = await complete(store, series);
    expect(stored(store, series.id).paidThrough).toBe(series.scheduledAt);
    await store.dispatch(reopenScheduledPayment({completed}));
    expect(stored(store, series.id).paidThrough).toBeUndefined();
  });

  it('leaves a payment changed or deleted since', async () => {
    const store = storeWith(series);
    const completed = await complete(store, series);
    store.dispatch(
      updateScheduledPayment({
        id: series.id,
        walletClientId: WALLET.clientId,
        changes: {paidThrough: series.scheduledAt + 1},
      }),
    );
    reconcileScheduledPaymentNotifications.mockClear();
    await store.dispatch(reopenScheduledPayment({completed}));
    expect(stored(store, series.id).paidThrough).toBe(series.scheduledAt + 1);
    await store.dispatch(reopenScheduledPayment({completed: null}));
    expect(reconcileScheduledPaymentNotifications).not.toHaveBeenCalled();
  });

  // A reset or delete during the send drops the wallet's payments too; the
  // payment must not come back for a wallet that no longer exists.
  it('puts nothing back once the wallet is gone', async () => {
    const store = storeWith(oneTime);
    const completed = await complete(store, oneTime);
    store.dispatch(resetWallet());
    reconcileScheduledPaymentNotifications.mockClear();
    const {payload} = await store.dispatch(reopenScheduledPayment({completed}));
    expect(payload).toBe(false);
    expect(store.getState().schedulePayment.scheduledPayments).toEqual({});
    expect(reconcileScheduledPaymentNotifications).not.toHaveBeenCalled();
  });

  // Hiding with "Delete schedule notifications" removes the wallet's
  // payments; one whose send was still running must not come back.
  it.each([
    [true, undefined],
    [false, expect.objectContaining({id: 'p-once'})],
  ])(
    'after the wallet was hidden (delete its schedules: %s)',
    async (deleteScheduleNotification, expected) => {
      const store = makeStore({
        ...WALLET,
        hideSettings: {
          isHidden: true,
          deleteScheduleNotification,
        },
      });
      store.dispatch(
        addScheduledPayment({...oneTime, walletClientId: WALLET.clientId}),
      );
      const completed = await complete(store, oneTime);
      await store.dispatch(reopenScheduledPayment({completed}));
      expect(stored(store, oneTime.id)).toEqual(expected);
    },
  );
});

describe('selectActiveScheduledPaymentsForCurrentWallet', () => {
  const base = {
    chain: 'ethereum',
    asset: {symbol: 'ETH'},
    recipientAddress: 'recipient',
    amount: '1',
    recurrence: {type: REPEAT_TYPE.NONE},
  };

  // A due payment whose send was cancelled or failed stays in the list, so it
  // can still be sent or deleted.
  it('lists upcoming and due payments, not stale ones', () => {
    const store = makeStore();
    [
      {...base, id: 'upcoming', scheduledAt: dayjs().add(1, 'day').valueOf()},
      {...base, id: 'due', scheduledAt: dayjs().subtract(1, 'hour').valueOf()},
      {
        ...base,
        id: 'stale',
        scheduledAt: dayjs().subtract(31, 'day').valueOf(),
      },
    ].forEach(payment =>
      store.dispatch(
        addScheduledPayment({...payment, walletClientId: WALLET.clientId}),
      ),
    );
    expect(
      selectActiveScheduledPaymentsForCurrentWallet(store.getState())
        .map(item => item.id)
        .sort(),
    ).toEqual(['due', 'upcoming']);
  });
});
