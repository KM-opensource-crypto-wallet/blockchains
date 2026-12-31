import BigNumber from 'bignumber.js';
import {HIGH_GAS_LIMIT} from 'dok-wallet-blockchain-networks/helper/evmTxReview';

export const FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. Check the new fee and try again.';

// The same for a payment a site asked for: its request is over then.
export const SITE_FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. Nothing was sent. Ask the site to send the request again.';

export const SITE_FEE_NOT_SHOWN_MESSAGE =
  'This transaction needs far more gas than most, and its network fee could not be shown. Nothing was sent. Ask the site to send the request again.';

// The swap page asks for the fee every 10 seconds, but not for one the user
// set, until a preset is chosen.
export const SWAP_FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. The new fee appears in about 10 seconds: check it and try again. If you set the fee yourself, choose "Recommended" first.';

export const feeAboveShownError = (message = FEE_ABOVE_SHOWN_MESSAGE) =>
  Object.assign(new Error(message), {
    userTitle: 'Network fee changed',
  });

/**
 * For a fee that is worked out again when a payment is signed: it may be at
 * most `margin` above the one the user confirmed. All in the same unit.
 * Without a fee that was shown nothing is signed.
 */
export const refuseFeeAboveShown = ({fee, shown, margin = 0, message}) => {
  const feeBN = new BigNumber(fee);
  const shownBN = new BigNumber(shown);
  if (!shownBN.gt(0) || !feeBN.isFinite() || feeBN.gt(shownBN.plus(margin))) {
    throw feeAboveShownError(message);
  }
};

/**
 * The gas limit a swap is signed with. `wanted` is the need of now plus 40 %,
 * `confirmed` the limit behind the fee on the screen (made the same way). It is
 * never above the confirmed one; when that leaves less than 20 % over the need
 * of now, the swap could run out of gas, so nothing is signed. Without a
 * confirmed limit there is nothing to hold it against.
 */
export const limitSwapGas = ({wanted, confirmed}) => {
  if (typeof confirmed !== 'bigint' || wanted <= confirmed) {
    return wanted;
  }
  // confirmed >= wanted / 1.4 * 1.2, in whole numbers.
  if (confirmed * 140n >= wanted * 120n) {
    return confirmed;
  }
  throw feeAboveShownError(SWAP_FEE_ABOVE_SHOWN_MESSAGE);
};

/**
 * An EVM transaction a site asked for, filled in by the wallet when it signs:
 * its fee may be at most 10 % above the highest one of the request screen
 * (`shown`: {gasLimit, maxPriceWei, tipWei, l1FeeWei}, null when there was
 * none). A price above that is lowered as long as it still gets the transaction
 * into the next block: it must hold the highest base fee of that block
 * (`getNextBaseFee`, null when unknown) and the tip, which may come down to the
 * one that was shown. Else nothing is signed. `isGasSet`: the gas limit came
 * with the request, so the screen named it.
 *
 * The limit counts for the whole fee, so what a rollup takes for L1 now
 * (`getL1Fee`, null when unknown: then as on the screen) leaves less for the
 * gas. No field of the transaction limits that part: it can still rise until
 * the transaction is in a block.
 */
export const limitSiteFee = async ({
  tx,
  shown,
  isGasSet,
  getNextBaseFee,
  getL1Fee,
}) => {
  const gasLimit = BigInt(tx.gasLimit);
  if (!shown) {
    if (!isGasSet && gasLimit > HIGH_GAS_LIMIT) {
      throw feeAboveShownError(SITE_FEE_NOT_SHOWN_MESSAGE);
    }
    return tx;
  }
  const field = tx.maxFeePerGas != null ? 'maxFeePerGas' : 'gasPrice';
  const shownL1Fee = BigInt(shown.l1FeeWei ?? 0);
  // '0' off the rollups; null when the screen had no answer of a node.
  const l1Fee = shown.l1FeeWei === '0' ? 0n : (await getL1Fee()) ?? shownL1Fee;
  const shownFee =
    BigInt(shown.gasLimit) * BigInt(shown.maxPriceWei) + shownL1Fee;
  // For the gas.
  const most = (shownFee * 110n) / 100n - l1Fee;
  if (gasLimit * BigInt(tx[field]) <= most) {
    return tx;
  }
  const mostPrice = most / gasLimit;
  const nextBaseFee = field === 'maxFeePerGas' ? await getNextBaseFee() : null;
  if (nextBaseFee != null) {
    const tip = BigInt(tx.maxPriorityFeePerGas ?? 0);
    const shownTip = BigInt(shown.tipWei ?? tip);
    const room = mostPrice - nextBaseFee;
    if (room >= tip || room >= shownTip) {
      return {
        ...tx,
        maxFeePerGas: mostPrice,
        maxPriorityFeePerGas: room < tip ? room : tip,
      };
    }
  }
  throw feeAboveShownError(SITE_FEE_ABOVE_SHOWN_MESSAGE);
};
