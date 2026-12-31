import {isBitcoinChain} from 'dok-wallet-blockchain-networks/helper';

// How a transaction can have ended. Some chains write FAIL (EVM, Hedera, XRP,
// Stellar), the others FAILED.
const SETTLED_STATUSES = new Set(['SUCCESS', 'FAILED', 'FAIL', 'RETURNED']);

/** Whether the outcome is final: nothing to ask for again, and not pending. */
export const isSettledStatus = status =>
  SETTLED_STATUSES.has(String(status).toUpperCase());

// The history of a Bitcoin coin holds all of its addresses, so each of them is
// "mine" there, not only the one that is shown. Elsewhere another address of
// the wallet has a history of its own.
const isOwnAddress = (address, coin) => {
  const others = isBitcoinChain(coin?.chain_name) ? coin.deriveAddresses : null;
  return (
    !!address &&
    [coin?.address, ...(others ?? []).map(item => item?.address)].some(
      own => own?.toUpperCase() === address.toUpperCase(),
    )
  );
};

/**
 * Whether the payment came in. Lightning says it itself (`paymentType`), and so
 * does a Solana token row that only cost this wallet something.
 */
export const isReceivedPayment = (transaction, coin) =>
  transaction?.paymentType != null
    ? transaction.paymentType === 1
    : isOwnAddress(transaction?.to, coin);

/** Whether the payment went out. */
export const isSentPayment = (transaction, coin) =>
  transaction?.paymentType != null
    ? transaction.paymentType === 0
    : isOwnAddress(transaction?.from, coin);

/**
 * Whether "Hide transactions under 1 dollar" leaves this row out. Only when
 * its price is known, and never a payment that still waits: its Speed up and
 * Cancel are reached through the list only.
 */
export const isHiddenAsSmall = (transaction, currencyRate) =>
  transaction?.transactionType === 'regular' &&
  isSettledStatus(transaction.status) &&
  Number(currencyRate) > 0 &&
  Number(transaction.amount) * Number(currencyRate) < 1;

/**
 * A token's transaction page can be about a call that is not a transfer of that
 * token: a stake, an unstake, a claim. The chain then answers `isStatusOnly`
 * (EVMChain.getTransaction): how the call ended, without an amount or receiver.
 * The page keeps the payment it was opened with and takes only the outcome.
 * With no payment of its own it has nothing to show (null).
 */
export const withOnChainStatus = (transaction, onChain) => {
  if (!transaction) {
    return null;
  }
  return {
    ...transaction,
    status: onChain.status,
    date: onChain.blockTimestamp
      ? new Date(parseInt(onChain.blockTimestamp, 16) * 1000).toISOString()
      : transaction.date,
    blockNumber: onChain.blockNumber,
    confirmations: onChain.confirmations,
  };
};
