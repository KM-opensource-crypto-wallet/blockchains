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
  parseBalance,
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
