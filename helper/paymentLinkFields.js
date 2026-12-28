/*
 * The fields of a payment link or code (`?address=..&amount=..&memo=..`).
 *
 * A link can name a field twice. Which one counts then depends on who reads
 * it, so the link does not say clearly what to pay. Such a link is refused,
 * the same way in both apps; the same value twice is harmless.
 */
import BigNumber from 'bignumber.js';

const PAYMENT_FIELDS = new Set([
  'address',
  'amount',
  'currency',
  'contract',
  'spl-token',
  'redirect_url',
  'fielddisable',
  'meta',
]);

// Names for the same thing: a code's memo is the first of these it has.
const MEMO_FIELDS = ['memo', 'dt', 'tag', 'destination_tag', 'destinationTag'];
// A TON code calls it "text". Elsewhere that is only a note for the payer.
const memoFieldsOf = link =>
  /^ton:/i.test(link) ? [...MEMO_FIELDS, 'text'] : MEMO_FIELDS;

/** The memo or tag of a link: the first of its names that has a value. */
export const readMemoField = readField =>
  MEMO_FIELDS.map(name => readField(name)).find(value => value?.trim());

export const PAYMENT_LINK_CONFLICT_TOAST = {
  type: 'errorToast',
  title: 'Payment link not used',
  message:
    'The link or code gives one of its fields, such as the address or amount, two different values. Ask the sender for a new one.',
};

// Not clear for every wallet: "ETH:USDT" fits a token of many networks.
export const UNCLEAR_COIN_TOAST = {
  type: 'errorToast',
  title: 'Payment link not used',
  message:
    'The link does not say clearly which of your coins to send. Ask the sender for the coin and its network, then open that coin and enter the payment there.',
};

export const OTHER_TOKEN_TOAST = {
  type: 'errorToast',
  title: 'Payment link not used',
  message:
    'The link asks for another token with the same symbol as yours. Paid with your token, the payment would not count.',
};

// The wallet cannot send the call such a code asks for, and coins sent to a
// contract without it can be lost. A token would be paid as TON.
export const TON_CODE_TOAST = {
  type: 'errorToast',
  title: 'Code not used',
  message:
    'The code asks for a token of TON or for a call of a contract, which the wallet cannot read from a code. To pay a token, open it in the wallet and enter the address and amount there.',
};

const decode = text => {
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
};

/**
 * The name of a coin in a link and in the pages of the web wallet:
 * "ethereum-usdt". A symbol can hold any character, so it is encoded. Null for
 * a missing coin.
 */
export const getCoinSlug = coin => {
  if (!coin) {
    return null;
  }
  const slug = `${coin.chain_name}-${coin.symbol}`.toLowerCase();
  try {
    // Older versions do not decode the name, and "$" is safe in an address.
    return encodeURIComponent(slug).split('%24').join('$');
  } catch (e) {
    return slug;
  }
};

/** The same coin name, however a browser or a sender encoded it. */
export const isSameSlug = (first, second) =>
  !!first &&
  !!second &&
  decode(first).toLowerCase() === decode(second).toLowerCase();

/**
 * "ethereum-usdt" as "ethereum:usdt". The first "-" ends the network, because
 * no network has one in its name and symbols do ("BTC-B").
 */
export const currencyFromSlug = slug => {
  const text = decode(slug);
  const cut = text.indexOf('-');
  return cut > 0 && cut < text.length - 1
    ? `${text.slice(0, cut)}:${text.slice(cut + 1)}`
    : null;
};

/**
 * What a payment link for a token adds. Anyone can make a token with the symbol
 * of another one, so the link names the contract too. Older versions ignore it.
 */
export const getLinkContractQuery = coin =>
  coin?.type === 'token' && coin.contractAddress
    ? `&contract=${encodeURIComponent(coin.contractAddress)}`
    : '';

// Only hex is the same contract in upper and lower case.
const contractKey = contract =>
  /^0x[0-9a-f]+$/i.test(contract) ? contract.toLowerCase() : contract;

/** False when the link names the contract of another token. */
export const isCoinOfLink = (coin, contract) =>
  !contract ||
  (coin?.type === 'token' &&
    contractKey(coin.contractAddress) === contractKey(contract));

// A browser reads a plain + as a space.
const decodeLikeBrowser = text => decode(text.replace(/\+/g, ' '));

// Only the first "=" ends a name: a memo or a link in it can hold more.
const readPairs = (query, readValue) =>
  query.split('&').map(pair => {
    const [rawName, ...rest] = pair.split('=');
    return [decode(rawName).trim(), readValue(rest.join('='))];
  });

const hasConflict = (text, readValue) => {
  const memoFields = memoFieldsOf(text).map(name => name.toLowerCase());
  const seen = new Map();
  const query = text.slice(text.indexOf('?') + 1);
  for (const [rawName, value] of readPairs(query, readValue)) {
    const name = rawName.toLowerCase();
    if (!PAYMENT_FIELDS.has(name) && !memoFields.includes(name)) {
      continue;
    }
    if (seen.has(name) && seen.get(name) !== value) {
      return true;
    }
    seen.set(name, value);
  }
  const memos = memoFields.map(name => seen.get(name)?.trim()).filter(Boolean);
  return new Set(memos).size > 1;
};

/**
 * Whether a link, a code or a query string gives a payment field two
 * different values, for a memo also under two of its names. Read both ways:
 * the phone keeps a plain +, the web app reads it as a space.
 */
export const hasConflictingPaymentFields = link => {
  const text = String(link ?? '');
  return hasConflict(text, decode) || hasConflict(text, decodeLikeBrowser);
};

// The name of the network or coin before the first ":". Our own receive codes
// hold the symbol as it is ("1INCH", "$WIF", "USD₮0"), so only a raw TON
// address ("0:…") and an Aptos token ("0x1::coin::T") are no names.
const CODE_PATTERN =
  /^(?!-?\d+:[0-9a-f]{64}\b)(?!0x[0-9a-f]+::)([^:?]+):([^?]*)(?:\?([\s\S]*))?$/i;

// "ton://transfer/<address>?amount=<nanotons>", as TON wallets write it.
const TON_TRANSFER_PATTERN = /^\/\/transfer\/([^/]+)\/?$/i;

/**
 * A scanned code: `{scheme, address, parameters, memo}`, only the text as
 * `address` when it is no code. `refusal`: the toast for a code that gives a
 * field two values or asks for what the wallet cannot send; there is nothing
 * to pay in the answer then.
 */
export const parseCryptoQrCodeString = code => {
  const text = String(code ?? '').trim();
  if (hasConflictingPaymentFields(text)) {
    return {refusal: PAYMENT_LINK_CONFLICT_TOAST};
  }
  const [, scheme, path, query] = CODE_PATTERN.exec(text) ?? [];
  if (!scheme) {
    return {address: text};
  }
  const pairs = query ? readPairs(query, decode) : [];
  const parameters = Object.fromEntries(pairs);
  let address = path;
  const tonAddress =
    /^ton$/i.test(scheme) && TON_TRANSFER_PATTERN.exec(path)?.[1];
  if (tonAddress) {
    if (pairs.some(([name]) => /^(jetton|bin|init)$/i.test(name))) {
      return {refusal: TON_CODE_TOAST};
    }
    address = tonAddress;
    // In the smallest unit.
    parameters.amount = /^\d+$/.test(parameters.amount)
      ? new BigNumber(parameters.amount).shiftedBy(-9).toFixed()
      : undefined;
  }
  // The memo or tag the code asks for: a payment to an exchange without it is
  // not credited.
  const memoFields = memoFieldsOf(text).map(name => name.toLowerCase());
  const memo = pairs
    .find(
      ([name, value]) =>
        memoFields.includes(name.toLowerCase()) && value.trim(),
    )?.[1]
    .trim();
  return {scheme: scheme.toUpperCase(), address, parameters, memo};
};
