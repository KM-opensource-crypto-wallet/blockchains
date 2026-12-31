import * as bitcoin from 'bitcoinjs-lib';

const PREFIXES = ['bc', 'tb', 'bcrt', 'ltc', 'tltc'];

/**
 * Whether an address names a SegWit version no network uses yet: 0 is "bc1q",
 * 1 is "bc1p" (Taproot). Our libraries also take 2 to 16, but nobody owns the
 * coins that are sent there. The address is decoded, because an old Litecoin
 * address can start with the same letters ("LTC1…").
 */
export const isUnusedSegwitAddress = address => {
  try {
    const {prefix, version} = bitcoin.address.fromBech32(address.trim());
    return PREFIXES.includes(prefix) && version > 1;
  } catch (e) {
    return false;
  }
};
