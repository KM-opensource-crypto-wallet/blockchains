/**
 *   npx jest dok-wallet-blockchain-networks/helper/fiatAmount.test.js
 */
import {getCoinAmountFromFiat} from 'dok-wallet-blockchain-networks/helper/fiatAmount';

describe('getCoinAmountFromFiat', () => {
  it.each([
    ['100', 50000, 8, '0.00200000'],
    ['100', '3', 2, '33.33'],
    ['0', 50000, 8, '0.00000000'],
    ['10', 2, 0, '5'],
    // Decimals not known.
    ['10', 4, undefined, '2.50000000'],
    // An emptied field, a coin without a price.
    ['', 50000, 8, ''],
    [undefined, 50000, 8, ''],
    ['.', 50000, 8, ''],
    ['100', 0, 8, ''],
    ['100', undefined, 8, ''],
    ['100', null, 8, ''],
    ['100', 'abc', 8, ''],
  ])('%s at a rate of %s with %s decimals is "%s"', (fiat, rate, dec, out) => {
    expect(getCoinAmountFromFiat(fiat, rate, dec)).toBe(out);
  });
});
