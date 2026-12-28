/*
 * When an approval counts as unlimited: from 2^128 on, and for every number
 * that is all ones in binary from 64 bits on (2^64 - 1, 2^96 - 1,
 * 2^112 - 1, 2^160 - 1, ...). A field filled to its largest number means "no
 * limit", and tokens such as UNI and COMP never lower an approval of
 * 2^96 - 1. A real amount does not look like that.
 */
const UNLIMITED_FROM = 2n ** 128n;
const SMALLEST_FULL_FIELD = 2n ** 64n - 1n;

export const isUnlimitedAmount = amount =>
  amount >= UNLIMITED_FROM ||
  // eslint-disable-next-line no-bitwise
  (amount >= SMALLEST_FULL_FIELD && (amount & (amount + 1n)) === 0n);
