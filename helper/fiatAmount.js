import BigNumber from 'bignumber.js';

/**
 * The coin amount for an amount of money typed into a form. '' when the field
 * is empty or the coin has no price: an amount that cannot be worked out must
 * be typed, never be "NaN".
 */
export const getCoinAmountFromFiat = (fiatAmount, currencyRate, decimals) => {
  const fiat = new BigNumber(
    fiatAmount === '' ? Number.NaN : fiatAmount ?? Number.NaN,
  );
  const rate = new BigNumber(currencyRate ?? Number.NaN);
  if (!fiat.isFinite() || !rate.isFinite() || rate.lte(0)) {
    return '';
  }
  const places = Number(decimals ?? Number.NaN);
  return fiat
    .dividedBy(rate)
    .toFixed(Number.isInteger(places) && places >= 0 ? places : 8);
};

/**
 * Both amounts of a form after a coin was picked in it: the money stays and
 * the coin amount is worked out again. Without a price both are empty.
 * `typedAmount` is an amount typed before any coin was picked: it can only
 * mean the first one, so it stays.
 */
export const getAmountsForCoin = (fiatAmount, coin, typedAmount) => {
  if (new BigNumber(fiatAmount || 0).gt(0)) {
    const amount = getCoinAmountFromFiat(
      fiatAmount,
      coin?.currencyRate,
      coin?.decimal,
    );
    return {amount, currencyAmount: amount && fiatAmount};
  }
  const typed = new BigNumber(typedAmount || 0);
  if (!typed.gt(0)) {
    return {amount: '', currencyAmount: ''};
  }
  const places = Number(coin?.decimal ?? Number.NaN);
  const amount =
    Number.isInteger(places) && places >= 0
      ? typed.decimalPlaces(places, BigNumber.ROUND_DOWN)
      : typed;
  const money = amount.times(coin?.currencyRate || 0);
  return {
    amount: amount.gt(0) ? amount.toFixed() : '',
    currencyAmount: money.gt(0) ? money.toFixed(2) : '',
  };
};
