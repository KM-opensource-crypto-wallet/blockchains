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

// Every network of this kind writes the same key in another way (Kusama,
// Bittensor `5…`), and money sent to a wrong form lands where the receiver
// does not look. So only Polkadot's own form is taken.
export const getInvalidAddressMessage = chain_name =>
  chain_name === 'polkadot'
    ? 'address is not valid. A Polkadot address starts with 1'
    : 'address is not valid';

/**
 * Whether a payment leaves the sender something, but less than the minimum.
 * A rest up to the fee does not count: it could not pay for a payment of its
 * own, and Max leaves one when the fee turns out a little lower. `kept` is what
 * stays on the account besides, when `balance` is only what can be sent.
 */
export const leavesTooLittleDot = ({
  balance,
  amount,
  fee = 0,
  kept = 0,
  minimum = POLKADOT_MIN_BALANCE,
}) => {
  const rest = new BigNumber(balance).minus(amount).minus(fee);
  return rest.gt(fee) && rest.plus(kept || 0).lt(minimum);
};
