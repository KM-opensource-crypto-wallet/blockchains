import BigNumber from 'bignumber.js';

// The slippage of a swap, in percent. 0 would be sent as "not set" (the
// provider's own value), and with a very high one the swap can lose almost all.
const MIN_SLIPPAGE = 0.01;
const MAX_SLIPPAGE = 50;
const HIGH_SLIPPAGE = 5;

/** Why `text` cannot be the slippage; '' when it can. Empty = not set. */
export const getSlippageProblem = text => {
  const value = String(text ?? '').trim();
  if (!value) {
    return '';
  }
  const percent = Number(value);
  return percent >= MIN_SLIPPAGE && percent <= MAX_SLIPPAGE
    ? ''
    : `Choose a value from ${MIN_SLIPPAGE} % to ${MAX_SLIPPAGE} %, or leave it empty for the provider's own value.`;
};

// Less the slippage, and less a tenth: prices move, shown amounts are rounded,
// and some tokens take a fee of their own.
const PAYOUT_MARGIN = 0.9;

/** The least a swap may pay out of the `amount` shown, as a BigNumber. */
export const getLeastPayout = ({amount, slippage}) =>
  new BigNumber(amount)
    .multipliedBy(1 - Math.min(Number(slippage) || 0, 100) / 100)
    .multipliedBy(PAYOUT_MARGIN);

/** A line for the swap screen; '' for a usual slippage. */
export const getHighSlippageNote = percent =>
  Number(percent) > HIGH_SLIPPAGE
    ? `High slippage: you can get up to ${Number(percent)} % less than shown.`
    : '';
