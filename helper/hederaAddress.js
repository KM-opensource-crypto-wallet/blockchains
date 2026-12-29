/*
 * Hedera account ids as text (pure). The SDK reads the five check letters of
 * `0.0.123-vfmkw` and throws them away, so a mistyped id would pass.
 */

const ACCOUNT_ID_RE = /^0\.0\.([1-9]\d{0,18})(?:-([a-z]{5}))?$/;
const MAX_ACCOUNT_NUM = 2n ** 63n - 1n;
// The ledger's own id, part of the check letters.
const LEDGER_IDS = {mainnet: 0, testnet: 1};

/** The check letters of `0.0.N` on one ledger (HIP-15). */
export const getHederaChecksum = (accountId, ledger = 'mainnet') => {
  const P3 = 26 ** 3;
  const P5 = 26 ** 5;
  const WEIGHT = 31;
  const digits = [...accountId].map(char => (char === '.' ? 10 : Number(char)));
  let even = 0;
  let odd = 0;
  let sum = 0;
  digits.forEach((digit, i) => {
    sum = (WEIGHT * sum + digit) % P3;
    if (i % 2 === 0) {
      even = (even + digit) % 11;
    } else {
      odd = (odd + digit) % 11;
    }
  });
  const ledgerHash = [LEDGER_IDS[ledger], 0, 0, 0, 0, 0, 0].reduce(
    (hash, byte) => (WEIGHT * hash + byte) % P5,
    0,
  );
  let code =
    ((((accountId.length % 5) * 11 + even) * 11 + odd) * P3 +
      sum +
      ledgerHash) %
    P5;
  code = (code * 1000003) % P5;
  let letters = '';
  for (let i = 0; i < 5; i++) {
    letters = String.fromCodePoint(97 + (code % 26)) + letters;
    code = Math.floor(code / 26);
  }
  return letters;
};

/** `0.0.N`, with right check letters when it has any. 0.0.0 is nobody. */
export const isHederaAccountIdText = (value, ledger) => {
  const match = typeof value === 'string' ? value.match(ACCOUNT_ID_RE) : null;
  if (!match || BigInt(match[1]) > MAX_ACCOUNT_NUM) {
    return false;
  }
  return !match[2] || match[2] === getHederaChecksum(`0.0.${match[1]}`, ledger);
};
