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

/** A line for the swap screen; '' for a usual slippage. */
export const getHighSlippageNote = percent =>
  Number(percent) > HIGH_SLIPPAGE
    ? `High slippage: you can get up to ${Number(percent)} % less than shown.`
    : '';
