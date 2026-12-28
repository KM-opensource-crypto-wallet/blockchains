import BigNumber from 'bignumber.js';
import {truncateToCoinDecimals} from 'dok-wallet-blockchain-networks/helper';

/**
 * Spendable balance: totalAmount (or the value of the manually selected UTXOs
 * on bitcoin chains) minus what the network keeps in the account (XRP and
 * Stellar, read at every refresh), clamped at zero.
 * With `decimals` it is cut (never rounded up) to the coin's decimals, so Max
 * fills in an amount the send form accepts.
 */
export const getAvailableAmount = ({
  totalAmount,
  minimumBalance,
  selectedUTXOsValue,
  decimals,
} = {}) => {
  const amount = selectedUTXOsValue || totalAmount || '0';
  const available = new BigNumber(amount).minus(
    new BigNumber(minimumBalance || '0'),
  );
  // toFixed, never toString: a balance under 1e-7 would render as "1.3e-7".
  return available.gt(0)
    ? truncateToCoinDecimals(available.toFixed(), decimals)
    : new BigNumber(0).toFixed();
};

/**
 * What a payment of `amount` really sends when the fee comes out of the same
 * balance: the amount, or the rest of `spendable` when that is less.
 */
export const getAmountAfterFee = ({amount, spendable, fee}) =>
  spendable
    ? BigNumber.max(
        BigNumber.min(amount, new BigNumber(spendable).minus(fee)),
        0,
      )
    : new BigNumber(amount);

/**
 * "1.2 XRP must stay in the account.", or '' when the network keeps nothing
 * back: why less can be sent than the wallet shows.
 */
export const getKeptBackNote = coin =>
  new BigNumber(coin?.minimumBalance).gt(0)
    ? `${new BigNumber(coin.minimumBalance).toFixed()} ${
        coin.symbol
      } must stay in the account.`
    : '';
