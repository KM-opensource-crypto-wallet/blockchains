/**
 *   npx jest dok-wallet-blockchain-networks/helper/approvalSpender.test.js
 */
import {requireShownSpender} from 'dok-wallet-blockchain-networks/helper/approvalSpender';

describe('requireShownSpender', () => {
  it('returns the spender the user saw', () => {
    expect(requireShownSpender('0xA', '0xA')).toBe('0xA');
  });

  it.each([
    ['0xA', '0xB'],
    [undefined, '0xB'],
    ['0xA', undefined],
    [undefined, undefined],
  ])('refuses when %p was shown and %p would be approved', (shown, used) => {
    expect(() => requireShownSpender(shown, used)).toThrow(
      /Nothing was approved/,
    );
  });
});
