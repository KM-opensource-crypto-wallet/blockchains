/*
 * Check of a "buy crypto" provider link before it is opened (pure, never
 * throws). The link comes from the backend; the coins bought through it are
 * delivered to the address the link names. So:
 *  - it must be an https link, and
 *  - when it names a delivery address, that must be the address the app
 *    asked for (the user's own).
 * A link that names no address (the provider got it in a server-side call)
 * cannot be checked here and is let through.
 */

// Parameter names the providers use for the delivery address, lower-cased
// with separators removed (wallet_address, walletAddress, cryptoAddress, ...).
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

const decode = text => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch (e) {
    return text;
  }
};

const normalizeName = name =>
  decode(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const sameAddress = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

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
  const named = readParams(url.trim()).filter(
    ([name, value]) => DELIVERY_ADDRESS_PARAMS.has(name) && value.trim(),
  );
  return named.every(([, value]) => sameAddress(value, walletAddress))
    ? null
    : BUY_LINK_PROBLEMS.ADDRESS_MISMATCH;
};
