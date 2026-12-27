import BigNumber from 'bignumber.js';

/**
 * The rows of a history. Anything but a list is no answer: an error, so that
 * the wallet keeps the history it knows and never shows an empty one.
 */
export const requireHistory = rows => {
  if (!Array.isArray(rows)) {
    throw new Error('The history could not be read');
  }
  return rows;
};

/**
 * A balance in the smallest unit, as text. Anything but a number is no answer,
 * never 0.
 */
export const requireAmount = amount => {
  const isNumber =
    ['number', 'string'].includes(typeof amount) &&
    new BigNumber(amount).isFinite();
  if (!isNumber) {
    throw new Error('The balance could not be read');
  }
  return amount.toString();
};
