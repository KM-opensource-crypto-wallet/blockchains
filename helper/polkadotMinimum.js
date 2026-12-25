import BigNumber from 'bignumber.js';

/*
 * The least a Polkadot account can hold (the "existential deposit"). When less
 * is left on it, the network removes the account and the rest is lost.
 *
 * DOT lives on Asset Hub, where this is 0.01 DOT (it was 1 DOT on the relay
 * chain). PolkadotChain reads the live value from the node; the send forms
 * have no connection and use this one.
 */
export const POLKADOT_MIN_BALANCE = '0.01';

export const POLKADOT_KEEP_MESSAGE = `Leave at least ${POLKADOT_MIN_BALANCE} DOT or send the total amount`;
export const POLKADOT_RECEIVER_MESSAGE = `Receiver address should have minimum ${POLKADOT_MIN_BALANCE} DOT`;

/**
 * Whether a payment leaves the sender something, but less than the minimum.
 * A rest up to the fee does not count: it could not pay for a payment of its
 * own, and Max leaves one when the fee turns out a little lower.
 */
export const leavesTooLittleDot = ({
  balance,
  amount,
  fee = 0,
  minimum = POLKADOT_MIN_BALANCE,
}) => {
  const rest = new BigNumber(balance).minus(amount).minus(fee);
  return rest.gt(fee) && rest.lt(minimum);
};
