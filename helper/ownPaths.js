/*
 * Addresses the user added with a derivation path of their own, for a wallet
 * that is made again from its phrase: only the path is taken over, address and
 * key are worked out again from the phrase and compared with the saved ones.
 */
import {
  getIndexFromDerivePath,
  isEVMChain,
  isValidDerivePath,
} from 'dok-wallet-blockchain-networks/helper';
import {
  GAP_LIMIT,
  getStandardChainItems,
  isKnownBitcoinChain,
  isLegacyWindowPath,
} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';

// What the switch for extra addresses adds: 0 to 49 in both apps. The user can
// switch it on again. Later ones come from web's button for 50 more, or were
// typed in; they are brought back one by one.
const EXTRA_ADDRESS_PATHS = {
  ethereum: index => `m/44'/60'/0'/${index}/0`,
  tron: index => `m/44'/195'/0'/${index}/0`,
  solana: index => `m/44'/501'/${index}'`,
};
const LAST_EXTRA_INDEX = 49;

// The receive and change addresses of an account: the row, and the index in it.
const STANDARD_PATH = /^(m(?:\/\d+'){3}\/[01]\/)(\d+)$/;
const ZCASH_ACCOUNT = /^m\/44'\/1(33)?'\/0'\//;

const isRowComplete = (allPaths, pathAt, first, last) => {
  for (let index = first; index <= last; index++) {
    if (!allPaths.has(pathAt(index))) {
      return false;
    }
  }
  return true;
};

const hasExtraAddresses = (chain_name, allPaths) =>
  !!EXTRA_ADDRESS_PATHS[chain_name] &&
  isRowComplete(allPaths, EXTRA_ADDRESS_PATHS[chain_name], 1, LAST_EXTRA_INDEX);

// Addresses the wallet lists or looks for by itself. It does so in a row
// without a gap, so an address that stands alone was added by the user, also
// when its path has the standard form. It makes 20 of each row with their keys.
// A Bitcoin row goes on, 20 beyond the last used address, but the wallet makes
// these from the public key (extendByGapLimit). One with a key was typed in, or
// picked as the address to show (setSelectedDeriveAddress).
const isListedAnyway = (chain_name, {derivePath, privateKey}, allPaths) => {
  if (isLegacyWindowPath(chain_name, derivePath)) {
    return true;
  }
  const extraPath = EXTRA_ADDRESS_PATHS[chain_name];
  if (extraPath) {
    const index = getIndexFromDerivePath(derivePath, chain_name);
    return (
      index <= LAST_EXTRA_INDEX &&
      derivePath === extraPath(index) &&
      hasExtraAddresses(chain_name, allPaths)
    );
  }
  const [, row, last] = STANDARD_PATH.exec(derivePath) ?? [];
  const isInFirst = Number(last) < GAP_LIMIT;
  const isOwnAccount = isKnownBitcoinChain(chain_name)
    ? getStandardChainItems(chain_name, [{derivePath}]).length > 0 &&
      (isInFirst || !privateKey)
    : chain_name === 'zcash' && ZCASH_ACCOUNT.test(derivePath) && isInFirst;
  return (
    !!row &&
    isOwnAccount &&
    isRowComplete(allPaths, index => row + index, 0, Number(last))
  );
};

const pickOwnPaths = (chain_name, items) => {
  const allPaths = new Set(items.map(item => item?.derivePath));
  const ownPaths = items
    .filter(
      item =>
        typeof item?.derivePath === 'string' &&
        isValidDerivePath(item.derivePath) &&
        (item.isCustom || !isListedAnyway(chain_name, item, allPaths)),
    )
    .map(({derivePath, address, privateKey}) => ({
      chain_name,
      derivePath,
      ...(address && {address}),
      ...(privateKey && {privateKey}),
    }));
  return hasExtraAddresses(chain_name, allPaths)
    ? [...ownPaths, {chain_name, isExtra: true}]
    : ownPaths;
};

/**
 * [{chain_name, derivePath, privateKey}] of a vault entry's `deriveKeys`, and
 * {chain_name, isExtra: true} where the switch for extra addresses was on.
 */
export const getOwnPathsOfVault = deriveKeys =>
  Object.entries(deriveKeys || {}).flatMap(([family, keys]) =>
    pickOwnPaths(
      family === 'evm' ? 'ethereum' : family,
      Object.entries(keys || {}).map(([derivePath, privateKey]) => ({
        derivePath,
        privateKey,
      })),
    ),
  );

/** The same of the coins of a backup, with `address` in place of the key. */
export const getOwnPathsOfCoins = coins => {
  const found = new Map();
  for (const coin of Array.isArray(coins) ? coins : []) {
    if (Array.isArray(coin?.deriveAddresses)) {
      const chain_name = isEVMChain(coin.chain_name)
        ? 'ethereum'
        : coin.chain_name;
      pickOwnPaths(chain_name, coin.deriveAddresses).forEach(
        ({derivePath, address, isExtra}) =>
          found.set(
            `${chain_name} ${derivePath}`,
            isExtra ? {chain_name, isExtra} : {chain_name, derivePath, address},
          ),
      );
    }
  }
  return [...found.values()];
};

const HEX_KEY = /^(0x)?[0-9a-f]{64}$/i;
const plainKey = key =>
  HEX_KEY.test(key) ? key.replace(/^0x/i, '').toLowerCase() : key;

/**
 * Whether `account`, worked out from the phrase, is the saved one. `saved` has
 * its key (vault) or its address (backup). Older versions wrote some keys in
 * another form; those cannot be compared as text and count as the same.
 */
export const isSameAccount = (saved, account) => {
  if (!account?.address || !account?.privateKey) {
    return false;
  }
  if (saved.privateKey) {
    return (
      HEX_KEY.test(saved.privateKey) !== HEX_KEY.test(account.privateKey) ||
      plainKey(saved.privateKey) === plainKey(account.privateKey)
    );
  }
  return isEVMChain(saved.chain_name)
    ? saved.address?.toLowerCase?.() === account.address.toLowerCase()
    : saved.address === account.address;
};
