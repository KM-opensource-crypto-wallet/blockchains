/*
 * Swap memos in THORChain / Maya form (SWAP:ASSET:DEST:LIMIT:AFFILIATE:FEE)
 * say where a swap pays out. Before such a memo is sent, its payout address
 * must be the one the user chose, a refund address after it
 * (DEST/REFUND) one of the wallet's own addresses on the chain the swap pays
 * from, and its affiliate fee at most SWAP_MEMO_MAX_AFFILIATE_BPS. A memo in
 * that form that asks for anything
 * but a swap is refused: on a bitcoin route any action, elsewhere the
 * network's own actions. Other memos (exchange deposit ids, binary payloads
 * of other bridges) are passed on unchanged. Pure, never throws.
 */
import {Buffer} from 'buffer';

const SWAP_ACTIONS = ['SWAP', 'S', '=', '=<'];
// The other THORChain / Maya actions and their short forms.
const OTHER_ACTIONS = [
  'ADD',
  'A',
  '+',
  'WITHDRAW',
  'WD',
  '-',
  'LOAN+',
  '$+',
  'LOAN-',
  '$-',
  'DONATE',
  'D',
  'RESERVE',
  'BOND',
  'UNBOND',
  'LEAVE',
  'NOOP',
  'NAME',
  'N',
  '~',
  'TRADE+',
  'TRADE-',
  'SECURE+',
  'SECURE-',
  'POOL+',
  'POOL-',
  'RUNEPOOL+',
  'RUNEPOOL-',
  'TCY',
  'TCY+',
  'TCY-',
  'M=<',
  'X',
  'EXEC',
  'REFERENCE',
  'R',
  'MIGRATE',
  'RAGNAROK',
  'CONSOLIDATE',
  'OUT',
  'REFUND',
];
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
  // One character per byte, so a binary payload stays recognisable.
  return Buffer.from(memo, 'hex').toString('latin1');
};

const PRINTABLE = /^[\x20-\x7e]*$/;
// Whitespace around a memo or its action (space, tab, line breaks), which
// the network may trim.
const isBlank = code => code === 0x20 || (code >= 0x09 && code <= 0x0d);
const trimBlank = text => {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text.charCodeAt(start))) {
    start++;
  }
  while (end > start && isBlank(text.charCodeAt(end - 1))) {
    end--;
  }
  return text.slice(start, end);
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

// The network takes a single fee once for every affiliate named, for at most
// MAX_AFFILIATES; several fees go one to each affiliate, in order.
const MAX_AFFILIATES = 5;

// The fee taken in all, or null when a fee cannot be read or the fees do not
// match the affiliates.
const totalBps = (fees, affiliateCount) => {
  let total = 0;
  for (const fee of fees) {
    if (!/^\d+$/.test(fee)) {
      return null;
    }
    total += Number(fee);
  }
  if (fees.length === 1) {
    return total * Math.max(1, Math.min(affiliateCount, MAX_AFFILIATES));
  }
  return fees.length > 1 && fees.length !== affiliateCount ? null : total;
};

/**
 * The reason to stop a swap whose memo pays out or refunds elsewhere or takes
 * a large affiliate fee, or null. `isHex`: the memo is hex (a bitcoin
 * OP_RETURN). `refundAddresses`: the wallet's own addresses on the chain the
 * swap pays from.
 */
export const getSwapMemoProblem = ({
  memo,
  isHex = false,
  destination,
  refundAddresses = [],
}) => {
  const raw = memoText(memo, isHex);
  const text = raw === null ? '' : trimBlank(raw);
  const colon = text.indexOf(':');
  const action = trimBlank(text.slice(0, colon)).toUpperCase();
  if (colon < 0 || !PRINTABLE.test(action)) {
    return null;
  }
  if (!SWAP_ACTIONS.includes(action)) {
    return isHex || OTHER_ACTIONS.includes(action)
      ? `${STOPPED} its memo does not ask for a swap. Choose another provider.`
      : null;
  }
  if (!PRINTABLE.test(text)) {
    return `${STOPPED} its memo cannot be read. Choose another provider.`;
  }
  const parts = text.split(':');
  // DEST may be followed by "/<refund address>".
  const [payout, ...refunds] = (parts[2] ?? '').split('/');
  if (!sameAddress(payout, destination)) {
    return `${STOPPED} it pays out to another address than the one you chose. Choose another provider.`;
  }
  const isOwn = address =>
    refundAddresses.some(own => sameAddress(address, own));
  if (refunds.some(refund => refund && !isOwn(refund))) {
    return `${STOPPED} it sends a refund to an address that is not yours. Choose another provider.`;
  }
  const affiliates = parts[4] ? parts[4].split('/') : [];
  const fees = parts[5] ? parts[5].split('/') : [];
  const bps = totalBps(fees, affiliates.length);
  if (bps === null) {
    return `${STOPPED} its affiliate fees cannot be read. Choose another provider.`;
  }
  if (bps > SWAP_MEMO_MAX_AFFILIATE_BPS) {
    return `${STOPPED} it takes an affiliate fee above ${
      SWAP_MEMO_MAX_AFFILIATE_BPS / 100
    }%. Choose another provider.`;
  }
  return null;
};
