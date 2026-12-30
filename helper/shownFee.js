import BigNumber from 'bignumber.js';

export const FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. Check the new fee and try again.';

// The same for a payment a site asked for: its request is over then.
export const SITE_FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. Nothing was sent. Ask the site to send the request again.';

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
