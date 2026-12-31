/**
 * Whether an address names a SegWit version no network uses yet. The letter
 * after "bc1" is the version: q is 0, p is 1 (Taproot). Our libraries also
 * take 2 to 16, but nobody owns the coins that are sent there.
 */
export const isUnusedSegwitAddress = address =>
  /^\s*(bc|tb|bcrt|ltc|tltc)1[^qp]/i.test(address);
