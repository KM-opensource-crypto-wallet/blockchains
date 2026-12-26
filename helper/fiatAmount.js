import BigNumber from 'bignumber.js';

/**
 * The coin amount for an amount of money typed into a form. '' when the field
 * is empty or the coin has no price: an amount that cannot be worked out must
 * be typed, never be "NaN".
 */
export const getCoinAmountFromFiat = (fiatAmount, currencyRate, decimals) => {
  const fiat = new BigNumber(fiatAmount === '' ? NaN : fiatAmount ?? NaN);
  const rate = new BigNumber(currencyRate ?? NaN);
  if (!fiat.isFinite() || !rate.isFinite() || rate.lte(0)) {
    return '';
  }
  const places = Number(decimals ?? NaN);
  return fiat
    .dividedBy(rate)
    .toFixed(Number.isInteger(places) && places >= 0 ? places : 8);
};
