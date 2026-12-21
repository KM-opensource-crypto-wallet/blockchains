/*
 * Swap and staking approvals: the address that gets access is shown before
 * the user approves, and only that address is approved. A quote or a provider
 * answer that changes in between stops the approval.
 */
export const APPROVAL_SPENDER_CHANGED_MESSAGE =
  'The address that gets access changed after it was shown. Nothing was approved. Please try again.';

/** @returns the spender to approve; throws unless it is the one shown. */
export const requireShownSpender = (shown, spender) => {
  if (!spender || shown !== spender) {
    throw new Error(APPROVAL_SPENDER_CHANGED_MESSAGE);
  }
  return spender;
};
