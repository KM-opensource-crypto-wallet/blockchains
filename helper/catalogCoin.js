/*
 * What a coin-catalogue entry may contain (pure, never throws).
 *
 * The catalogue (`/list-crypto`, `/list-crypto-group`) only describes coins:
 * their names, network and contract. A wallet's addresses and keys are always
 * derived on the device from its own phrase or imported key. So an entry is
 * cut down to its known descriptive fields as soon as it arrives, and whatever
 * is used to build a wallet coin has its key material stripped again, since
 * coin definitions also come from lists saved earlier.
 */

// The fields of a catalogue coin the apps read. Everything else is dropped.
export const CATALOG_COIN_FIELDS = Object.freeze([
  '_id',
  'name',
  'symbol',
  'type',
  'chain_name',
  'chain_symbol',
  'chain_display_name',
  'contractAddress',
  'decimal',
  'icon',
  'order',
  'status',
  'chainId',
  'token_type',
  'page',
]);

// Fields that say where a coin's funds are and who can spend them. A coin
// definition (from the catalogue, or a token the user adds) never sets them:
// resolveWallet derives them for the wallet the coin is added to.
export const COIN_KEY_MATERIAL_FIELDS = Object.freeze([
  'address',
  'privateKey',
  'publicKey',
  'accountId',
  'extendedPublicKey',
  'extendedPrivateKey',
  'deriveAddresses',
  'phrase',
  'appVersion',
  'wallet',
  'chain_existing_coin',
]);

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasOwn = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key);

const isSimpleValue = value =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean';

/** A catalogue coin cut down to its descriptive fields; null if not a coin. */
export const sanitizeCatalogCoin = coin => {
  if (!isPlainObject(coin)) {
    return null;
  }
  const out = {};
  CATALOG_COIN_FIELDS.forEach(field => {
    if (hasOwn(coin, field) && isSimpleValue(coin[field])) {
      out[field] = coin[field];
    }
  });
  return out;
};

export const sanitizeCatalogCoins = coins =>
  Array.isArray(coins) ? coins.map(sanitizeCatalogCoin).filter(Boolean) : [];

/** A coin group: its own simple fields, and its coins sanitized. */
export const sanitizeCatalogGroup = group => {
  if (!isPlainObject(group)) {
    return null;
  }
  const out = {};
  Object.keys(group).forEach(field => {
    if (field !== 'coins' && isSimpleValue(group[field])) {
      out[field] = group[field];
    }
  });
  out.coins = sanitizeCatalogCoins(group.coins);
  return out;
};

/**
 * The body of a catalogue response ({data: [...], ...paging}) with every
 * entry of `data` passed through `sanitizeEntry`. Other shapes are returned
 * as they are (errors, empty bodies).
 */
export const sanitizeCatalogResponse = (body, sanitizeEntry) =>
  isPlainObject(body) && Array.isArray(body.data)
    ? {...body, data: body.data.map(sanitizeEntry).filter(Boolean)}
    : body;

/**
 * A coin definition without any key material, for building a wallet coin
 * from it. Never use this on a coin that already belongs to a wallet: its
 * address and keys are its own.
 */
export const stripCoinKeyMaterial = coin => {
  if (!isPlainObject(coin)) {
    return coin;
  }
  const out = {};
  Object.keys(coin).forEach(field => {
    if (!COIN_KEY_MATERIAL_FIELDS.includes(field)) {
      out[field] = coin[field];
    }
  });
  return out;
};
