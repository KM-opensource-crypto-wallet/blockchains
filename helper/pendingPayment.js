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
 * Whether a row of the explorer's history settles a pending payment: it is
 * that transaction, or another one the wallet sent with the same nonce (then
 * the pending one can never confirm). The history also lists what others sent
 * to the wallet, with their own nonces, so a nonce alone says nothing.
 *
 * The sender of a token row (`isToken`) is what the token reports, and anyone
 * can make a token report a transfer of 0 from any address: such a row counts
 * only when it moves an amount.
 */
export const isSettledBy = (pending, item, {address, isToken = false}) => {
  if (lower(pending?.txHash) && lower(pending.txHash) === lower(item?.hash)) {
    return true;
  }
  return (
    hasValue(pending?.nonce) &&
    String(pending.nonce) === String(item?.nonce) &&
    !!lower(address) &&
    lower(item?.from) === lower(address) &&
    (!isToken || (toBigIntOrNull(item?.value) ?? 0n) > 0n)
  );
};

/**
 * True unless the saved payment is of another token with the same symbol: the
 * lists are kept by network, symbol and address. Payments saved before the
 * contract was saved too (`contractAddress` missing) count as of this coin.
 */
export const isPendingPaymentOfCoin = (saved, coin) =>
  saved?.contractAddress === undefined ||
  lower(saved.contractAddress || '') === lower(coin?.contractAddress || '');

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
export const SPEED_UP_BLOCKED_NOTICE =
  'The app has no copy of its own for this transaction and it is not a plain transfer, so it cannot be sped up safely from here. You can cancel it and send it again.';
export const SPEED_UP_BATCH_NOTICE =
  'This is a batch of payments. A Speed up would be sent without the batch setup it needs, so it is not offered. You can cancel it and send the batch again.';

// execute((address,uint256,bytes)[]), the batch contract's only entry point
const BATCH_EXECUTE_SELECTOR = '0x3f707e6b';

/**
 * A batch is sent as an execute() call to the wallet's own account, signed
 * together with its account setup (EIP-7702). A Speed up would re-sign it
 * as a plain transaction without that setup; a Cancel sends nothing of it,
 * so only a Cancel is offered. Other data sent to the wallet itself is a
 * plain payment.
 */
const isBatchCall = transaction => {
  const sent = transaction?.extraPendingTransactionData;
  return (
    !!lower(sent?.from) &&
    lower(sent?.from) === lower(sent?.to) &&
    lower(sent?.data).startsWith(BATCH_EXECUTE_SELECTOR)
  );
};

/**
 * Whether the details of a pending payment come from the network instead of
 * the app's own record. A Cancel re-sends nothing of the payment (it is an
 * empty transaction to the wallet itself), so it never needs a check.
 */
export const needsSpeedUpCheck = (transaction, isCancelTransaction) =>
  !isCancelTransaction &&
  !!transaction &&
  transaction?.extraPendingTransactionData?.isLocallyVerified !== true;

const ERC20_TRANSFER_SELECTOR = '0xa9059cbb';
// selector + two 32-byte words, as hex after "0x"
const ERC20_TRANSFER_LENGTH = 2 + 8 + 64 + 64;

/**
 * What a payment does, read only from the fields that get signed
 * ({to, value, data}):
 *  - {kind: 'coin', receiver}             no data: the value goes to `to`
 *  - {kind: 'token', receiver, contract}  exactly transfer(address,uint256)
 *                                         with no value attached
 *  - {kind: 'contract', contract}         anything else
 */
export const describePendingPayment = payment => {
  const to = typeof payment?.to === 'string' ? payment.to : '';
  const data = lower(payment?.data) || '0x';
  if (data === '0x') {
    return {
      kind: 'coin',
      receiver: to,
      amountRaw: (toBigIntOrNull(payment?.value ?? 0) ?? 0n).toString(),
    };
  }
  const isPlainTokenTransfer =
    data.startsWith(ERC20_TRANSFER_SELECTOR) &&
    data.length === ERC20_TRANSFER_LENGTH &&
    /^[0-9a-f]+$/.test(data.slice(2)) &&
    // the address word is left-padded with zeros
    /^0{24}$/.test(data.slice(10, 34)) &&
    toBigIntOrNull(payment?.value ?? 0) === 0n;
  if (isPlainTokenTransfer) {
    return {
      kind: 'token',
      receiver: `0x${data.slice(34, 74)}`,
      contract: to,
      amountRaw: BigInt(`0x${data.slice(74)}`).toString(),
    };
  }
  return {kind: 'contract', contract: to};
};

/**
 * What the Speed up screens must do for this transaction:
 *  - null: nothing, the details are the app's own record (or it is a Cancel)
 *  - {blocked: true, message}: no Speed up; it is not a plain transfer and
 *    its details come from the network, so no screen could show truthfully
 *    what would be signed
 *  - {blocked: false, message, label, receiver, contract, amount}: show the
 *    receiver and amount (taken from the fields that get signed) and ask
 *    for the tick
 *
 * `coin` is the wallet's own coin the screen is open for. Its decimals are
 * used for the amount only when the payment is that coin; a token the wallet
 * does not know is shown in its smallest unit instead of trusting decimals
 * reported by the network.
 */
export const getSpeedUpCheck = (transaction, isCancelTransaction, coin) => {
  if (!isCancelTransaction && isBatchCall(transaction)) {
    return {blocked: true, message: SPEED_UP_BATCH_NOTICE};
  }
  if (!needsSpeedUpCheck(transaction, isCancelTransaction)) {
    return null;
  }
  const payment = describePendingPayment(
    transaction?.extraPendingTransactionData,
  );
  if (payment.kind === 'contract' || !payment.receiver) {
    return {blocked: true, message: SPEED_UP_BLOCKED_NOTICE};
  }
  return {
    blocked: false,
    message: SPEED_UP_CHECK_NOTICE,
    label: SPEED_UP_CHECK_LABEL,
    receiver: payment.receiver,
    contract: payment.contract,
    amount: describeAmount(payment, coin),
  };
};

// EVM chains count their own coin in 18 decimals.
const EVM_COIN_DECIMALS = 18;

const formatUnits = (raw, decimals) => {
  const digits = raw.padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals
    ? digits.slice(digits.length - decimals).replace(/0+$/, '')
    : '';
  return fraction ? `${whole}.${fraction}` : whole;
};

// The wallet's decimals for the token at `contract` when `coin` is that
// token, else null.
const tokenDecimalsOf = (coin, contract) => {
  const decimals = Number(coin?.decimal);
  const isThisToken =
    typeof coin?.contractAddress === 'string' &&
    lower(coin.contractAddress) === lower(contract) &&
    Number.isInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 36;
  return isThisToken ? decimals : null;
};

const describeAmount = (payment, coin) => {
  if (payment.kind === 'coin') {
    const symbol = coin?.chain_symbol ? ` ${coin.chain_symbol}` : '';
    return `${formatUnits(payment.amountRaw, EVM_COIN_DECIMALS)}${symbol}`;
  }
  const decimals = tokenDecimalsOf(coin, payment.contract);
  return decimals !== null
    ? `${formatUnits(payment.amountRaw, decimals)} ${coin?.symbol ?? ''}`.trim()
    : `${payment.amountRaw} (in the smallest unit of the token)`;
};

/**
 * How much of `coin` a signed record sends, in whole units, or null when the
 * record is not a plain transfer of that coin. The success message uses it,
 * so it names what was signed.
 */
export const getSignedPaymentAmount = (record, coin) => {
  if (!isPendingPaymentRecord(record)) {
    return null;
  }
  const payment = describePendingPayment(record);
  if (payment.kind === 'coin') {
    return coin?.contractAddress
      ? null
      : formatUnits(payment.amountRaw, EVM_COIN_DECIMALS);
  }
  const decimals =
    payment.kind === 'token' ? tokenDecimalsOf(coin, payment.contract) : null;
  return decimals !== null ? formatUnits(payment.amountRaw, decimals) : null;
};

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
