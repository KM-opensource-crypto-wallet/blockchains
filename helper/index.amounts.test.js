/**
 * Amounts between display units and the smallest unit. A token with 0
 * decimals is a real case (its smallest unit is one token); only a missing
 * or unreadable decimals value gives '0'.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/index.amounts.test.js
 */
import {
  calculatePrice,
  convertToSmallAmount,
  getCoinDecimalsMessage,
  hasMoreDecimalsThan,
  multiplyBNWithFixed,
  parseBalance,
  sumUtxoValues,
  truncateToCoinDecimals,
} from 'dok-wallet-blockchain-networks/helper';

describe('amounts and decimals', () => {
  it('converts with 0 decimals', () => {
    expect(convertToSmallAmount('25', 0)).toBe('25');
    expect(parseBalance('25', 0)).toBe('25');
    expect(calculatePrice('25', 0, '2')).toBe('50.00');
  });

  it('still converts with the usual decimals', () => {
    expect(convertToSmallAmount('1.5', 6)).toBe('1500000');
    expect(parseBalance('1500000', '6')).toBe('1.5');
  });

  it('gives 0 when the decimals are missing or not a whole number', () => {
    for (const decimals of [undefined, null, '', 'x', -1, 1.5]) {
      expect(convertToSmallAmount('1', decimals)).toBe('0');
      expect(parseBalance('1', decimals)).toBe('0');
    }
  });
});

// An amount from a scanned code or a payment link is cut to the coin's
// decimals before it is shown, so the form shows what will be signed.
describe('truncateToCoinDecimals', () => {
  it('cuts extra decimals and never rounds up', () => {
    expect(truncateToCoinDecimals('0.5', 0)).toBe('0');
    expect(truncateToCoinDecimals('0.05', 1)).toBe('0');
    expect(truncateToCoinDecimals('1.999999', 2)).toBe('1.99');
    expect(truncateToCoinDecimals('0.1234567891', '9')).toBe('0.123456789');
    // The shown amount and the signed amount now agree.
    expect(convertToSmallAmount(truncateToCoinDecimals('0.5', 0), 0)).toBe('0');
    expect(convertToSmallAmount(truncateToCoinDecimals('0.05', 1), 1)).toBe(
      '0',
    );
  });

  it('keeps an amount that already fits', () => {
    expect(truncateToCoinDecimals('12.5', 6)).toBe('12.5');
    expect(truncateToCoinDecimals('7', 0)).toBe('7');
    expect(truncateToCoinDecimals('1e-7', 8)).toBe('0.0000001');
  });

  it('leaves the value alone when it or the decimals cannot be read', () => {
    expect(truncateToCoinDecimals('abc', 6)).toBe('abc');
    expect(truncateToCoinDecimals('1.23456', undefined)).toBe('1.23456');
    expect(truncateToCoinDecimals('', 6)).toBe('');
    expect(truncateToCoinDecimals(undefined, 6)).toBeUndefined();
  });

  // A link amount such as 1e5000000 would otherwise be written out as
  // 5,000,001 digits; left as it is, the form refuses it.
  it('leaves an amount far beyond any balance as it is', () => {
    expect(truncateToCoinDecimals('1e5000000', 18)).toBe('1e5000000');
    expect(truncateToCoinDecimals('1e101', 0)).toBe('1e101');
  });

  it('still writes out the largest real amounts in full', () => {
    expect(truncateToCoinDecimals('1e100', 0)).toBe(`1${'0'.repeat(100)}`);
    expect(truncateToCoinDecimals('1.5e21', 6)).toBe('1500000000000000000000');
  });
});

describe('multiplyBNWithFixed', () => {
  it('gives 0 for a value far beyond any balance', () => {
    expect(multiplyBNWithFixed('1e5000000', '1234.5', 2)).toBe('0');
  });

  // An emptied amount field, a coin without a price.
  it.each([
    ['', '2'],
    ['1', ''],
    ['1', null],
    [null, '2'],
    ['x', '2'],
  ])('gives 0 for %p times %p, never "NaN"', (value, rate) => {
    expect(multiplyBNWithFixed(value, rate, 2)).toBe('0');
  });

  it('still multiplies real amounts', () => {
    expect(multiplyBNWithFixed('1.5', '2', 2)).toBe('3.00');
    expect(multiplyBNWithFixed('1e50', '2', 0)).toBe(`2${'0'.repeat(50)}`);
  });
});

describe('hasMoreDecimalsThan', () => {
  it('is true only when the amount has more decimals than the coin', () => {
    expect(hasMoreDecimalsThan('0.5', 0)).toBe(true);
    expect(hasMoreDecimalsThan('0.05', '1')).toBe(true);
    expect(hasMoreDecimalsThan('1.123', 2)).toBe(true);
    expect(hasMoreDecimalsThan('1.12', 2)).toBe(false);
    expect(hasMoreDecimalsThan('1.10', 1)).toBe(false);
    expect(hasMoreDecimalsThan('5', 0)).toBe(false);
  });

  it('is false when the amount or the decimals cannot be read', () => {
    expect(hasMoreDecimalsThan('abc', 2)).toBe(false);
    expect(hasMoreDecimalsThan('', 2)).toBe(false);
    expect(hasMoreDecimalsThan(undefined, 2)).toBe(false);
    expect(hasMoreDecimalsThan('1.123', undefined)).toBe(false);
  });
});

describe('getCoinDecimalsMessage', () => {
  it('says how many decimals the coin takes', () => {
    expect(getCoinDecimalsMessage(6)).toBe('Up to 6 decimals');
    expect(getCoinDecimalsMessage('1')).toBe('Up to 1 decimal');
    expect(getCoinDecimalsMessage(0)).toBe('Whole numbers only');
  });
});

describe('sumUtxoValues', () => {
  it('adds the coin values exactly', () => {
    expect(sumUtxoValues([{value: 0.0001}, {value: 0.0002}])).toBe('0.0003');
    expect(sumUtxoValues([{value: 0.1}, {value: 0.2}])).toBe('0.3');
    expect(sumUtxoValues([{value: 1e-8}, {value: '21000000'}])).toBe(
      '21000000.00000001',
    );
  });

  it('is 0 for no coins', () => {
    expect(sumUtxoValues([])).toBe('0');
    expect(sumUtxoValues(undefined)).toBe('0');
  });
});
