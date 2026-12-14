/*
 * The app's own record of an EVM payment it signed, kept with the pending
 * transaction (pure, never throws). "Speed up" re-signs a pending payment
 * with a higher fee; what it re-signs must be this record, taken from the
 * bytes the wallet signed, not what a network node says the payment was.
 */

const hasValue = value => value !== undefined && value !== null;

const lower = value => (typeof value === 'string' ? value.toLowerCase() : '');

const toBigIntOrNull = value => {
  try {
    return hasValue(value) && value !== '' ? BigInt(value) : null;
  } catch (e) {
    return null;
  }
};

/**
 * {from, to, value, data, nonce} of a signed transaction (an ethers
 * Transaction, or the same fields), with the value as a decimal string so it
 * can be stored. Null when a field a payment always has is missing.
 */
export const toPendingPaymentRecord = tx => {
  try {
    const value = toBigIntOrNull(tx?.value);
    const nonce = Number(tx?.nonce);
    if (
      typeof tx?.from !== 'string' ||
      typeof tx?.to !== 'string' ||
      value === null ||
      !Number.isInteger(nonce) ||
      nonce < 0
    ) {
      return null;
    }
    return {
      from: tx.from,
      to: tx.to,
      value: value.toString(),
      data: typeof tx.data === 'string' && tx.data ? tx.data : '0x',
      nonce,
    };
  } catch (e) {
    return null;
  }
};

/** True for a record toPendingPaymentRecord made (also after a reload). */
export const isPendingPaymentRecord = record =>
  !!record &&
  typeof record === 'object' &&
  typeof record.from === 'string' &&
  typeof record.to === 'string' &&
  toBigIntOrNull(record.value) !== null &&
  Number.isInteger(record.nonce);

/** Whether two descriptions of a payment are the same payment. */
export const isSamePendingPayment = (a, b) => {
  const valueA = toBigIntOrNull(a?.value ?? 0);
  const valueB = toBigIntOrNull(b?.value ?? 0);
  return (
    !!a &&
    !!b &&
    lower(a.from) === lower(b.from) &&
    lower(a.to) === lower(b.to) &&
    (lower(a.data) || '0x') === (lower(b.data) || '0x') &&
    valueA !== null &&
    valueA === valueB &&
    hasValue(a.nonce) &&
    Number(a.nonce) === Number(b.nonce)
  );
};

/**
 * The saved record of the pending transaction with this hash, from the
 * stored pending lists ({[key]: [{hash, date, sent}]}), or null.
 */
export const findSavedPendingPayment = (pendingTransactions, hash) => {
  if (
    !pendingTransactions ||
    typeof pendingTransactions !== 'object' ||
    typeof hash !== 'string' ||
    !hash
  ) {
    return null;
  }
  for (const list of Object.values(pendingTransactions)) {
    if (!Array.isArray(list)) {
      continue;
    }
    const found = list.find(item => lower(item?.hash) === hash.toLowerCase());
    if (found) {
      return isPendingPaymentRecord(found.sent) ? found.sent : null;
    }
  }
  return null;
};

export const SPEED_UP_CHECK_NOTICE =
  'The app has no copy of its own for this payment, so the receiver and amount come from the network. Check them before you speed it up.';
export const SPEED_UP_CHECK_LABEL = 'I checked the receiver and the amount';

/**
 * Whether the user must confirm the details before a Speed up: true when
 * they do not come from the app's own record. A Cancel re-sends nothing of
 * the payment (it is an empty transaction to the wallet itself), so it never
 * needs the check.
 */
export const needsSpeedUpCheck = (transaction, isCancelTransaction) =>
  !isCancelTransaction &&
  !!transaction &&
  transaction?.extraPendingTransactionData?.isLocallyVerified !== true;

// What this app itself signed, by transaction hash, for the running session:
// the chain code records it at signing time, and the send flow stores it with
// the pending transaction.
const LOCALLY_SIGNED_LIMIT = 50;
const locallySigned = new Map();

/** Records a signed transaction (its hash plus from/to/value/data/nonce). */
export const rememberLocallySignedEvmTransaction = signed => {
  const record = toPendingPaymentRecord(signed);
  if (typeof signed?.hash !== 'string' || !signed.hash || !record) {
    return;
  }
  locallySigned.delete(signed.hash);
  locallySigned.set(signed.hash, record);
  if (locallySigned.size > LOCALLY_SIGNED_LIMIT) {
    locallySigned.delete(locallySigned.keys().next().value);
  }
};

/** {from, to, value, data, nonce} this app signed under `hash`, or null. */
export const getLocallySignedEvmTransaction = hash =>
  (typeof hash === 'string' && locallySigned.get(hash)) || null;
