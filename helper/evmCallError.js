/*
 * What a failed eth_call / eth_estimateGas means. ethers reports every error
 * of these two as a call that failed (CALL_EXCEPTION, "missing revert data"),
 * a rate limit or a broken node included. Only data the call returned, or the
 * node's own words, say that the call itself fails.
 */
const nodeTextOf = error =>
  error?.info?.error?.message ??
  error?.error?.message ??
  (/^missing revert data/i.test(error?.message ?? '')
    ? ''
    : error?.message ?? '');

const hasRevertData = error => !!error?.data || !!error?.reason;

const REVERTED_RE =
  /revert|always failing transaction|invalid opcode|invalid jump|bad (instruction|jump)/i;
// Also what a call runs into when the money or the gas is short.
const FAILED_RE =
  /insufficient (funds|balance|allowance)|gas required exceeds|exceeds (allowance|balance|block gas limit)|out of gas|execution (fail|error)|stack (under|over)flow/i;

/** The contract turned the call down. */
export const isCallReverted = error =>
  hasRevertData(error) || REVERTED_RE.test(nodeTextOf(error));

/** The call fails, for whatever reason; false: the node gave no answer. */
export const isFailedCall = error =>
  error?.code === 'INSUFFICIENT_FUNDS' ||
  isCallReverted(error) ||
  FAILED_RE.test(nodeTextOf(error));

/** Why the contract turned it down, as text ('' when it did not say). */
export const getRevertReason = error =>
  error?.reason || error?.revert?.name || '';

/** Whether it did so because the approval is missing. */
export const isAllowanceMissing = error =>
  /allowance/i.test(`${getRevertReason(error)} ${nodeTextOf(error)}`);
