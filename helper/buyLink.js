/*
 * Check of a "buy crypto" provider link before it is opened (pure, never
 * throws). The link comes from the backend; the coins bought through it are
 * delivered to the address the link names. So:
 *  - it must be an https link, and
 *  - every delivery address it names must be the address the app asked for
 *    (the user's own), also in the links it carries (the backend wraps the
 *    Transak widget in a page of ours: dokwallet.com/buy-tk?url=<widget>).
 * A link that names no address (the provider got it in a server-side call)
 * cannot be checked here and is let through.
 */

// Parameter names the providers use for the delivery address, lower-cased
// with separators removed (wallet_address, walletAddress, cryptoAddress, ...).
// The whole value must be the user's address.
const DELIVERY_ADDRESS_PARAMS = new Set([
  'address',
  'walletaddress',
  'cryptoaddress',
  'payoutaddress',
  'recipientaddress',
  'destinationaddress',
  'useraddress',
  'toaddress',
]);

// Parameter names that carry several delivery addresses at once: JSON
// (MoonPay walletAddresses={"eth":"0x..."}, Coinbase addresses={"0x...":
// ["base"]} and destinationWallets=[{"address":"0x..."}]) or a list
// (wallets=eth:0x...,base:0x...). Every address in them must be the user's.
const MULTI_ADDRESS_PARAMS = new Set([
  'walletaddresses',
  'addresses',
  'destinationwallets',
  'wallets',
]);

// Any other name that mentions an address or a wallet (receiveAddress,
// walletAddressesData, walletAddress[eth], ...) is read like the names
// above, so a provider parameter we do not list cannot carry someone else's
// address either. Only values shaped like an address count there (flags,
// amounts and chain names never do), and names that mention an address but
// do not say where the coins go are skipped: the coin's own contract
// (contractAddress, tokenAddress, mintAddress), proofs and ids
// (addressSignature, walletId), form flags (disableWalletAddressForm), the
// wallet type and version, memos and tags, e-mail addresses, partner and
// fee wallets.
const MENTIONS_DELIVERY = /address|wallet/;
const NOT_DELIVERY =
  /contract|token|asset|mint|sign|hash|ids?$|form|type|version|memo|tag|mail|fee|partner|referr|affiliate/;

// Links inside the link are read this many levels deep; a link nested
// deeper cannot be checked, so it is refused. (Any value with a query or a
// fragment counts as a link here.)
const MAX_LINK_DEPTH = 3;

export const BUY_LINK_PROBLEMS = {
  NOT_HTTPS: 'not_https',
  ADDRESS_MISMATCH: 'address_mismatch',
};

export const BUY_LINK_MESSAGES = {
  [BUY_LINK_PROBLEMS.NOT_HTTPS]:
    'The provider link could not be opened safely. Please try another provider.',
  [BUY_LINK_PROBLEMS.ADDRESS_MISMATCH]:
    'The provider link does not deliver to your wallet address, so it was not opened. Please try another provider.',
};

// Decoded the way a browser's URLSearchParams decodes: each run of %XX
// escapes on its own, so one malformed escape (`%ZZ`, a stray `%`) does not
// leave the rest of the value encoded; a run that is not valid UTF-8 gives
// its ASCII characters (the delimiters) and U+FFFD for the other bytes.
const decodeRun = run => {
  try {
    return decodeURIComponent(run);
  } catch (e) {
    return run
      .match(/%[0-9a-f]{2}/gi)
      .map(escape => {
        const byte = parseInt(escape.slice(1), 16);
        return byte < 0x80 ? String.fromCharCode(byte) : '\uFFFD';
      })
      .join('');
  }
};
const decode = text =>
  text.replace(/\+/g, ' ').replace(/(?:%[0-9a-f]{2})+/gi, decodeRun);

const normalizeName = name =>
  decode(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

// EVM (0x + 40 hex) and bech32/bech32m (bc1..., ltc1..., cosmos1...,
// addr1...: written all lower- or all upper-case) are the same address in
// any case. Every other format (base58: Solana, Tron, XRP, legacy Bitcoin;
// Stellar; TON; ...) is case-sensitive: a case-changed address is another
// account, so it must match exactly.
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const BECH32_ADDRESS = /^[a-z0-9]+1[02-9ac-hj-np-z]{6,}$/;

const isBech32 = address =>
  (address === address.toLowerCase() || address === address.toUpperCase()) &&
  BECH32_ADDRESS.test(address.toLowerCase());

const sameAddress = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const first = a.trim();
  const second = b.trim();
  if (first === second) {
    return true;
  }
  const caseless =
    (EVM_ADDRESS.test(first) && EVM_ADDRESS.test(second)) ||
    (isBech32(first) && isBech32(second));
  return caseless && first.toLowerCase() === second.toLowerCase();
};

// Shaped like an address of a chain the wallet supports: one word of 25 or
// more letters, digits, '_', ':' or '-' (0x..., base58, bech32,
// bitcoincash:..., TON), a Hedera account id (0.0.1234) or a Filecoin id
// address (f01234). A UUID is not one.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const looksLikeAddress = text =>
  (/^[\w:-]{25,}$/.test(text) ||
    /^\d+\.\d+\.\d+(-[a-z]{5})?$/.test(text) ||
    /^[ft]0\d+$/i.test(text)) &&
  !UUID.test(text);

/** Every name=value pair after the `?` and after the `#` of a link. */
const readParams = url => {
  const params = [];
  const [beforeHash, ...hashParts] = url.split('#');
  const queries = [beforeHash.split('?').slice(1).join('?')];
  const hash = hashParts.join('#');
  if (hash.includes('=')) {
    queries.push(
      hash.includes('?') ? hash.split('?').slice(1).join('?') : hash,
    );
  }
  for (const query of queries) {
    for (const pair of query.split('&')) {
      const index = pair.indexOf('=');
      if (index > 0) {
        params.push([
          normalizeName(pair.slice(0, index)),
          decode(pair.slice(index + 1)),
        ]);
      }
    }
  }
  return params;
};

// A value still encoded after this many more decodes cannot be checked.
const MAX_DECODES = 4;
const UNREADABLE = Symbol('unreadable');

// A browser drops tabs and line breaks from a link before it reads it, so
// `%7<tab>7` is `%77` there and something else here: a link or a value with a
// control character in any reading is not checked but refused.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

// An encoded `%`, `?`, `#`, `&` or `=`: what is left of a link or a query
// after it was encoded once more than it was read.
const ENCODED_DELIMITER = /%(?:25|3f|23|26|3d)/i;

/**
 * The links inside a parameter value, to check their parameters too: any
 * reading of the value with a query or a fragment, whatever its scheme looks
 * like (a browser also opens `https:/host`, `https:\\host`, `//host`). The
 * value as it is, and again after each further decode while an encoded
 * delimiter is left in it: the page that opens an inner link may decode it
 * once more, so encoding a link (or part of its query) more than once does
 * not hide it. UNREADABLE when it is still encoded after MAX_DECODES more
 * decodes, or has a control character in it.
 */
const readLinks = value => {
  const links = [];
  let text = value.trim();
  for (let round = 0; ; round++) {
    if (CONTROL_CHARACTER.test(text)) {
      return UNREADABLE;
    }
    if (/[?#]/.test(text)) {
      links.push(text);
    }
    if (!ENCODED_DELIMITER.test(text)) {
      return links;
    }
    if (round >= MAX_DECODES) {
      return UNREADABLE;
    }
    text = decode(text);
  }
};

/** Every string in parsed JSON, object keys included. */
const jsonStrings = node => {
  if (typeof node === 'string') {
    return [node];
  }
  if (!node || typeof node !== 'object') {
    return [];
  }
  const keys = Array.isArray(node) ? [] : Object.keys(node);
  return keys.concat(...Object.values(node).map(jsonStrings));
};

/**
 * The values in a field that may hold several addresses: every string of a
 * JSON object or array (keys too: some providers key by address), otherwise
 * each item of a comma-separated list. Null for JSON that cannot be read:
 * the provider might still read it, so it is not guessed at.
 */
const readListedValues = value => {
  const text = value.trim();
  if (!/^[[{]/.test(text)) {
    return text.split(/[\s,;]+/);
  }
  try {
    return jsonStrings(JSON.parse(text));
  } catch (e) {
    return null;
  }
};

/**
 * A listed value is fine when it is the user's address (also as
 * `chain:address`) or is not shaped like an address at all (chain names,
 * tags, amounts).
 */
const isOwnOrNotAddress = (item, walletAddress) => {
  const text = item.trim();
  const readings = [text, text.replace(/^[a-z][\w-]{0,23}:/i, '')];
  return (
    readings.some(reading => sameAddress(reading, walletAddress)) ||
    !readings.some(looksLikeAddress)
  );
};

/** True when one name=value pair delivers only to the user's address. */
const isOwnDeliveryParam = (name, value, walletAddress) => {
  if (!value.trim()) {
    return true;
  }
  if (DELIVERY_ADDRESS_PARAMS.has(name)) {
    return sameAddress(value, walletAddress);
  }
  const listsAddresses =
    MULTI_ADDRESS_PARAMS.has(name) ||
    (MENTIONS_DELIVERY.test(name) && !NOT_DELIVERY.test(name));
  if (!listsAddresses) {
    return true;
  }
  const listed = readListedValues(value);
  return (
    listed !== null &&
    listed.every(item => isOwnOrNotAddress(item, walletAddress))
  );
};

/**
 * True when every delivery address in the link, and in the links its
 * parameters carry (up to MAX_LINK_DEPTH deep), is the user's.
 */
const deliversToUser = (url, walletAddress, depth) =>
  readParams(url).every(([name, value]) => {
    const links = readLinks(value);
    if (
      links === UNREADABLE ||
      (links.length > 0 && depth >= MAX_LINK_DEPTH) ||
      !links.every(link => deliversToUser(link, walletAddress, depth + 1))
    ) {
      return false;
    }
    return isOwnDeliveryParam(name, value, walletAddress);
  });

/**
 * Null when the link may be opened, otherwise one of BUY_LINK_PROBLEMS.
 * `walletAddress` is the delivery address the app asked for;
 * `deliveryAddress` is the one the backend says it gave the provider, when
 * it says so (links that carry no address).
 */
export const getBuyLinkProblem = (url, walletAddress, deliveryAddress) => {
  if (typeof url !== 'string' || !/^https:\/\/[^\s/?#]+/i.test(url.trim())) {
    return BUY_LINK_PROBLEMS.NOT_HTTPS;
  }
  if (typeof walletAddress !== 'string' || !walletAddress.trim()) {
    return null;
  }
  if (
    typeof deliveryAddress === 'string' &&
    deliveryAddress.trim() &&
    !sameAddress(deliveryAddress, walletAddress)
  ) {
    return BUY_LINK_PROBLEMS.ADDRESS_MISMATCH;
  }
  return !CONTROL_CHARACTER.test(url.trim()) &&
    deliversToUser(url.trim(), walletAddress, 0)
    ? null
    : BUY_LINK_PROBLEMS.ADDRESS_MISMATCH;
};

const BUY_LINK_REQUEST_FAILED =
  'The provider could not be reached. Please try again.';
// The backend's own words when the provider refused to start a purchase
// (e.g. "Transak did not open a purchase: <the provider's reason>").
const PROVIDER_REFUSED = /^[\w .-]{1,40} did not open a purchase\b/;

/**
 * The order for a provider link: what our server reads (config/requestFields.js)
 * and nothing else of the offer or the coin.
 */
export const getBuyOrder = (offer, {selectedCoin, ...order}) => ({
  provider_name: offer?.provider_name,
  toAmount: offer?.toAmount,
  extraData: offer?.extraData,
  selectedCoin: {
    symbol: selectedCoin?.symbol,
    chain_name: selectedCoin?.chain_name,
    walletAddress: selectedCoin?.walletAddress,
    type: selectedCoin?.type,
  },
  ...order,
});

/** What to tell the user when the backend could not make a provider link. */
export const getBuyLinkRequestError = error => {
  if (error?.isOrderStopped) {
    return error.message;
  }
  const message = error?.response?.data?.message;
  return typeof message === 'string' && PROVIDER_REFUSED.test(message)
    ? message.slice(0, 240)
    : BUY_LINK_REQUEST_FAILED;
};
