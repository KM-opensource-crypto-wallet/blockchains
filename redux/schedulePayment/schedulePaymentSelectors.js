import {createSelector} from '@reduxjs/toolkit';
import {isScheduledPaymentStale} from 'utils/scheduleRecurrence';

export const selectIsSubmittingSchedulePayment = state =>
  state.schedulePayment?.isSubmitting || false;

const EMPTY_SCHEDULED_PAYMENTS = [];

export const selectScheduledPaymentsForCurrentWallet = state => {
  const clientId = state.wallets?.currentWalletClientId;
  if (!clientId) {
    return EMPTY_SCHEDULED_PAYMENTS;
  }
  return (
    state.schedulePayment?.scheduledPayments?.[clientId] ||
    EMPTY_SCHEDULED_PAYMENTS
  );
};

export const selectScheduledPaymentsByClientId = (state, clientId) => {
  if (!clientId) {
    return EMPTY_SCHEDULED_PAYMENTS;
  }
  return (
    state.schedulePayment?.scheduledPayments?.[clientId] ||
    EMPTY_SCHEDULED_PAYMENTS
  );
};

// Payments with an upcoming occurrence, and due ones not yet paid: a payment
// leaves the list once its send has a transaction hash
// (completeScheduledPayment), so a due payment whose send was cancelled or
// failed can still be sent or deleted. Stale ones are pruned by
// pruneExpiredScheduledPayments, but that runs on focus/foreground, so the
// list itself must never render one.
export const selectActiveScheduledPaymentsForCurrentWallet = createSelector(
  [selectScheduledPaymentsForCurrentWallet],
  scheduledPayments =>
    scheduledPayments.filter(item => !isScheduledPaymentStale(item)),
);
