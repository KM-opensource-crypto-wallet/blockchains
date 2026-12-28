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

// DOT and ADA rewards are only shown: the wallet cannot unstake or withdraw
// them. TRX and SOL have their own staking pages.
const STAKED_TEXTS = {
  polkadot:
    'is staked or held by the network. It counts in your total, but this wallet cannot unstake or send it.',
  cardano:
    'of staking rewards count in your total, but this wallet cannot withdraw or send them.',
};

// Tron: energy and bandwidth are what the wallet itself can unstake.
const stakedForOthers = coin =>
  coin?.chain_name === 'tron'
    ? new BigNumber(coin.stakingBalance)
        .minus(coin.energyBalance)
        .minus(coin.bandwidthBalance)
    : new BigNumber(0);

/**
 * Why the total is more than what the coin page and the send form show, ''
 * when nothing is staked and nothing is being unstaked.
 */
export const getStakedNote = coin => {
  const note = (amount, text) => {
    const value = new BigNumber(amount);
    return value.gt(0) ? `${value.toFixed()} ${coin.symbol} ${text}` : '';
  };
  return [
    note(
      coin?.stakingBalance,
      STAKED_TEXTS[coin?.chain_name] ??
        'is staked. It counts in your total and can be sent after you unstake it.',
    ),
    note(
      stakedForOthers(coin),
      'of it is staked for other accounts: take it back before you unstake it.',
    ),
    note(
      coin?.unstakingBalance,
      'is being unstaked. It counts in your total. The staking page shows when you can withdraw it.',
    ),
  ]
    .filter(Boolean)
    .join(' ');
};
