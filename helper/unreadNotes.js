/*
 * What a screen says about data the last refresh could not read (the marks of
 * getCoinSnapshot in service/wallet.service.js). '' when there is nothing to
 * say.
 */

// Never "the last known amount": a coin just added was never read.
const NO_PRICES_NOTE =
  'The prices could not be updated, so values may be old or missing.';

/** For the list of coins of a wallet. */
export const getUnreadCoinsNote = coins => {
  const count = coins.filter(coin => coin?.isBalanceUnread).length;
  const balances =
    count === coins.length
      ? 'Your balances could not be updated.'
      : `${count} of ${coins.length} balances could not be updated.`;
  return [
    count && `${balances} The amounts shown may be wrong.`,
    coins.some(coin => coin?.isPriceUnread) && NO_PRICES_NOTE,
  ]
    .filter(Boolean)
    .join(' ');
};

/** For the page of one coin. */
export const getUnreadCoinNote = coin =>
  [
    coin?.isBalanceUnread &&
      'The balance could not be updated. The amount shown may be wrong.',
    coin?.isPriceUnread &&
      'The price could not be updated, so the value may be old or missing.',
  ]
    .filter(Boolean)
    .join(' ');

/** For the history of a coin. */
export const getUnreadHistoryNote = coin => {
  if (!coin?.isHistoryUnread) {
    return '';
  }
  return coin.transactions?.length
    ? 'The history could not be updated. New transactions may be missing.'
    : 'Your transactions could not be loaded. Try again in a moment.';
};
