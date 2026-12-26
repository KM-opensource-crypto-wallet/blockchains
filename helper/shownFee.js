import BigNumber from 'bignumber.js';

export const FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. Check the new fee and try again.';

// The same for a payment a site asked for: its request is over then.
export const SITE_FEE_ABOVE_SHOWN_MESSAGE =
  'The network fee is now higher than the fee you confirmed. Nothing was sent. Ask the site to send the request again.';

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
