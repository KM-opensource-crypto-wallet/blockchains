import {isAllZero} from 'dok-wallet-blockchain-networks/helper/zeroAddress';

describe('isAllZero', () => {
  it('is true for zeros only', () => {
    expect(isAllZero(new Uint8Array(32))).toBe(true);
    expect(isAllZero([0, 0])).toBe(true);
  });

  it('is false for anything else', () => {
    expect(isAllZero(Uint8Array.from([0, 0, 1]))).toBe(false);
    expect(isAllZero(Uint8Array.from([1, 0, 0]))).toBe(false);
    // No bytes at all say nothing about an address.
    [new Uint8Array(0), null, undefined].forEach(bytes =>
      expect(isAllZero(bytes)).toBe(false),
    );
  });
});
