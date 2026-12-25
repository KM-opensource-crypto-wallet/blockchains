// How a transaction can have ended. Some chains write FAIL (EVM, Hedera, XRP,
// Stellar), the others FAILED.
const SETTLED_STATUSES = new Set(['SUCCESS', 'FAILED', 'FAIL', 'RETURNED']);

/** Whether the outcome is final: nothing to ask for again, and not pending. */
export const isSettledStatus = status =>
  SETTLED_STATUSES.has(String(status).toUpperCase());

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
