/*
 * Swap memos in THORChain / Maya form (SWAP:ASSET:DEST:LIMIT:AFFILIATE:FEE)
 * say what a swap pays out, and where. Before such a memo is sent, its asset
 * must be the chosen coin, its payout address the one the user chose, a refund
 * address after it (DEST/REFUND) one of the wallet's own addresses on the chain
 * the swap pays from, its affiliate fee at most SWAP_MEMO_MAX_AFFILIATE_BPS, and
 * its minimum not far below the amount shown. Nothing may come after the fee.
 * A memo in that form that asks for anything but a swap is refused: on a
 * bitcoin route any action, elsewhere the network's own actions. Other memos
 * (exchange deposit ids, binary payloads of other bridges) are passed on
 * unchanged. Pure, never throws.
 */
import {Buffer} from 'buffer';
import BigNumber from 'bignumber.js';
import {getLeastPayout} from 'dok-wallet-blockchain-networks/helper/slippage';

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

// The network ends a memo at the first "|"; some providers write an id of their
// own behind it. One with a ":" is not cut off: read by a node that does not
// end there, it would be more fields.
const memoFields = text => {
  const [, fields] = /^([^|]*)\|[^:]*$/.exec(text) ?? [];
  return trimBlank(fields ?? text).split(':');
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

// How the memo names the networks, and its one or two letter names of coins.
// Two of those mean another coin on Maya than on THORChain.
const MEMO_CHAINS = {
  bitcoin: 'BTC',
  bitcoin_legacy: 'BTC',
  bitcoin_segwit: 'BTC',
  bitcoin_taproot: 'BTC',
  bitcoin_cash: 'BCH',
  litecoin: 'LTC',
  dogecoin: 'DOGE',
  zcash: 'ZEC',
  ethereum: 'ETH',
  base: 'BASE',
  arbitrum: 'ARB',
  avalanche: 'AVAX',
  binance_smart_chain: 'BSC',
  polygon: 'POL',
  cosmos: 'GAIA',
  thorchain: 'THOR',
  cardano: 'ADA',
  tron: 'TRON',
  ripple: 'XRP',
  solana: 'SOL',
};
const SHORT_ASSETS = {
  A: ['AVAX.AVAX', 'ARB.ETH'],
  B: ['BTC.BTC'],
  C: ['BCH.BCH'],
  D: ['DOGE.DOGE', 'DASH.DASH'],
  E: ['ETH.ETH'],
  F: ['BASE.ETH'],
  G: ['GAIA.ATOM'],
  K: ['KUJI.KUJI'],
  L: ['LTC.LTC'],
  M: ['MAYA.CACAO'],
  P: ['POL.POL'],
  R: ['THOR.RUNE'],
  RUNE: ['THOR.RUNE'],
  S: ['BSC.BNB'],
  TR: ['TRON.TRX'],
  X: ['XRP.XRP', 'XRD.XRD'],
  Z: ['ZEC.ZEC'],
};

// Whether `asset` is the coin: CHAIN.SYMBOL, for a token also with its contract
// (CHAIN.SYMBOL-CONTRACT, in full or only the last characters). The network
// itself finds a token by those characters, so the symbol, which our list can
// write in another way, does not have to be the same then. Other separators
// stand for claims the network keeps itself, not for the coin.
const MIN_CONTRACT_END = 4;
const isMemoAssetOf = (asset, coin) => {
  const [, chain, symbol, contract] =
    /^([^./~-]+)\.([^-]+)(?:-(.+))?$/.exec(asset) ?? [];
  const chainCode =
    MEMO_CHAINS[coin?.chain_name] ?? String(coin?.chain_name).toUpperCase();
  const coinContract = String(coin?.contractAddress || '').toUpperCase();
  if (chain !== chainCode || (contract && !coinContract.endsWith(contract))) {
    return false;
  }
  return (
    symbol === String(coin?.symbol ?? '').toUpperCase() ||
    contract?.length >= MIN_CONTRACT_END
  );
};

const namesCoin = (asset, coin) => {
  const name = trimBlank(asset ?? '').toUpperCase();
  return (SHORT_ASSETS[name] ?? [name]).some(item => isMemoAssetOf(item, coin));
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

// LIMIT (or LIMIT/INTERVAL/QUANTITY of a swap in parts): the least the network
// pays out, else it sends the money back. Always in 1e-8 of the coin, whatever
// digits the coin has, and sometimes written short ("194e6"). 0 or nothing:
// there is no minimum. Null when it cannot be read.
const LIMIT_DECIMALS = 8;
const readMinimum = parts => {
  const [limit] = trimBlank(parts[3] ?? '').split('/');
  if (!limit) {
    return new BigNumber(0);
  }
  return /^\d+(\.\d+)?(e\d{1,2})?$/i.test(limit)
    ? new BigNumber(limit).shiftedBy(-LIMIT_DECIMALS)
    : null;
};

/** For the confirm screen, next to a swap that has no minimum. */
export const NO_SWAP_MINIMUM_NOTE =
  'The provider sets no minimum for this swap. If the price moves before it is done, you can receive much less than shown.';

/** Whether the memo asks for a swap and sets no minimum for it. */
export const hasNoSwapMinimum = ({memo, isHex = false}) => {
  const parts = memoFields(trimBlank(memoText(memo, isHex) ?? ''));
  return (
    parts.length > 1 &&
    SWAP_ACTIONS.includes(trimBlank(parts[0]).toUpperCase()) &&
    !!readMinimum(parts)?.isZero()
  );
};

/**
 * The reason to stop a swap whose memo pays out or refunds elsewhere, pays out
 * another coin than `coin`, takes a large affiliate fee or could pay out far
 * less than the `amount` shown (less the `slippage`, in percent), or null.
 * `isHex`: the memo is hex (a bitcoin OP_RETURN). `refundAddresses`: the
 * wallet's own addresses on the chain the swap pays from.
 */
export const getSwapMemoProblem = ({
  memo,
  isHex = false,
  destination,
  coin,
  refundAddresses = [],
  amount,
  slippage,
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
  const parts = memoFields(text);
  if (!namesCoin(parts[1], coin)) {
    return `${STOPPED} its memo asks for another coin than ${coin?.symbol}. Choose another provider.`;
  }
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
  // AGGREGATOR:TOKEN:MINIMUM: another contract takes the coin, and what arrives
  // is not what the fields before say.
  if (parts.slice(6).some(trimBlank)) {
    return `${STOPPED} the coin goes on to another exchange than shown. Choose another provider.`;
  }
  const minimum = readMinimum(parts);
  if (!minimum) {
    return `${STOPPED} the minimum it pays out cannot be read. Choose another provider.`;
  }
  const shown = new BigNumber(amount);
  if (
    minimum.gt(0) &&
    shown.gt(0) &&
    minimum.lt(getLeastPayout({amount: shown, slippage}))
  ) {
    return `${STOPPED} it could pay out only ${minimum.toFixed()} of the ${shown.toFixed()} ${
      coin?.symbol
    } shown. Choose another provider.`;
  }
  return null;
};
