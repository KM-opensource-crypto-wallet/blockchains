/*
 * Swap memos in THORChain / Maya form (SWAP:ASSET:DEST:LIMIT:AFFILIATE:FEE)
 * say where a swap pays out. Before such a memo is sent, its payout address
 * must be the one the user chose and its affiliate fee at most
 * SWAP_MEMO_MAX_AFFILIATE_BPS. Other memos (exchange deposit ids, other
 * bridges) are passed on unchanged. Pure, never throws.
 */
import {Buffer} from 'buffer';

const SWAP_ACTIONS = ['SWAP', 'S', '='];
// In basis points (1/100 of a percent), all affiliates together.
export const SWAP_MEMO_MAX_AFFILIATE_BPS = 300;

const STOPPED = 'The swap was stopped:';

const memoText = (memo, isHex) => {
  if (typeof memo !== 'string' || !memo) {
    return null;
  }
  if (!isHex) {
    return memo;
  }
  if (!/^([0-9a-fA-F]{2})+$/.test(memo)) {
    return null;
  }
  const text = Buffer.from(memo, 'hex').toString('utf8');
  return /^[\x20-\x7e]+$/.test(text) ? text : null;
};

const stripPrefix = address =>
  String(address ?? '')
    .trim()
    .replace(/^bitcoincash:/i, '');

// Hex (0x…) and bech32 addresses have one case; base58 ones are exact.
const sameAddress = (a, b) => {
  const x = stripPrefix(a);
  const y = stripPrefix(b);
  if (!x || !y) {
    return false;
  }
  if (x === y) {
    return true;
  }
  const singleCase = value =>
    value === value.toLowerCase() || value === value.toUpperCase();
  const isHexAddress = value => /^0x[0-9a-f]+$/i.test(value);
  return (
    x.toLowerCase() === y.toLowerCase() &&
    (isHexAddress(x) || singleCase(x)) &&
    (isHexAddress(y) || singleCase(y))
  );
};

const totalBps = fees => {
  let total = 0;
  for (const fee of fees) {
    if (!/^\d+$/.test(fee)) {
      return null;
    }
    total += Number(fee);
  }
  return total;
};

/**
 * The reason to stop a swap whose memo pays out elsewhere or takes a large
 * affiliate fee, or null. `isHex`: the memo is hex (a bitcoin OP_RETURN).
 */
export const getSwapMemoProblem = ({memo, isHex = false, destination}) => {
  const text = memoText(memo, isHex);
  const parts = text?.split(':');
  if (!parts || !SWAP_ACTIONS.includes(parts[0].toUpperCase())) {
    return null;
  }
  // DEST may be followed by "/<refund address>".
  const payout = (parts[2] ?? '').split('/')[0];
  if (!sameAddress(payout, destination)) {
    return `${STOPPED} it pays out to another address than the one you chose. Choose another provider.`;
  }
  const fees = parts[5] ? parts[5].split('/') : [];
  const bps = totalBps(fees);
  if (bps === null || bps > SWAP_MEMO_MAX_AFFILIATE_BPS) {
    return `${STOPPED} it takes an affiliate fee above ${
      SWAP_MEMO_MAX_AFFILIATE_BPS / 100
    }%. Choose another provider.`;
  }
  return null;
};
