import {isClaimableDeposit} from 'dok-wallet-blockchain-networks/helper/lightningDeposits';

describe('isClaimableDeposit', () => {
  it.each([
    ['0.00004700', true],
    [0.00000001, true],
    ['0', false],
    ['0.00000000', false],
    ['-0.00000120', false],
    [undefined, false],
    ['', false],
  ])('receivedAmount %p → %p', (receivedAmount, expected) => {
    expect(isClaimableDeposit({receivedAmount})).toBe(expected);
  });

  it('is false without a deposit', () => {
    expect(isClaimableDeposit(undefined)).toBe(false);
  });
});
