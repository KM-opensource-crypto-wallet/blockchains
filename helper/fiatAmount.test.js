/**
 *   npx jest dok-wallet-blockchain-networks/helper/fiatAmount.test.js
 */
import {
  getAmountsForCoin,
  getCoinAmountFromFiat,
} from 'dok-wallet-blockchain-networks/helper/fiatAmount';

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

describe('getAmountsForCoin', () => {
  const EMPTY = {amount: '', currencyAmount: ''};

  it('keeps the money and works out the amount of the new coin', () => {
    expect(getAmountsForCoin('100', {currencyRate: 2000, decimal: 4})).toEqual({
      amount: '0.0500',
      currencyAmount: '100',
    });
  });

  it('empties both when the amount cannot be worked out', () => {
    expect(getAmountsForCoin('100', {decimal: 4})).toEqual(EMPTY);
    expect(getAmountsForCoin('100', undefined)).toEqual(EMPTY);
    // The coin before had no price: its amount says nothing about this one.
    expect(getAmountsForCoin('0', {currencyRate: 2000})).toEqual(EMPTY);
    expect(getAmountsForCoin('', {currencyRate: 2000})).toEqual(EMPTY);
  });

  it('keeps an amount typed before any coin was picked', () => {
    const coin = {currencyRate: 2000, decimal: 4};
    expect(getAmountsForCoin('0', coin, '0.5')).toEqual({
      amount: '0.5',
      currencyAmount: '1000.00',
    });
    // Never more digits than the coin has.
    expect(getAmountsForCoin('', coin, '0.123456')).toEqual({
      amount: '0.1234',
      currencyAmount: '246.80',
    });
    expect(getAmountsForCoin('', {decimal: 4}, '0.5')).toEqual({
      amount: '0.5',
      currencyAmount: '',
    });
    expect(getAmountsForCoin('', coin, '0.00001')).toEqual(EMPTY);
    expect(getAmountsForCoin('', coin, '')).toEqual(EMPTY);
    // Money wins: it is what the user typed last.
    expect(getAmountsForCoin('100', coin, '7').amount).toBe('0.0500');
  });
});
