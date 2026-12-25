import BigNumber from 'bignumber.js';

/**
 * Whether claiming this Lightning deposit leaves anything after its fee
 * (`receivedAmount`, the deposit less the fee, in BTC). A deposit smaller
 * than its fee cannot be claimed now; the fee can fall later.
 */
export const isClaimableDeposit = deposit =>
  new BigNumber(deposit?.receivedAmount ?? NaN).gt(0);

/** Names one deposit, wherever it is in the list now. */
export const getDepositKey = deposit => `${deposit?.txid}:${deposit?.vout}`;
