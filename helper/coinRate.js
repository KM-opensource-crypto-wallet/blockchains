/*
 * A coin's `currencyRate` and fiat values are in the user's currency, but do
 * not say which one. When the currency changes they are dropped until the
 * next refresh: the send form turns a typed fiat amount into coins with this
 * rate, and no rate is safe while a rate of another currency is not.
 */

export const withoutRate = coin => ({
  ...coin,
  currencyRate: 0,
  totalCourse: '0',
  stakingCourse: '0',
  totalBalanceCourse: '0',
  ...(Array.isArray(coin?.staking) && {
    staking: coin.staking.map(item => ({...item, fiatAmount: '0'})),
  }),
  ...(Array.isArray(coin?.transactions) && {
    transactions: coin.transactions.map(item => ({...item, totalCourse: '0'})),
  }),
});

/**
 * A coin whose prices were asked in `pricedIn`, as it may be stored now that
 * the user's currency is `localCurrency`.
 */
export const keepRateOfCurrency = (coin, pricedIn, localCurrency) =>
  coin && pricedIn !== localCurrency ? withoutRate(coin) : coin;
