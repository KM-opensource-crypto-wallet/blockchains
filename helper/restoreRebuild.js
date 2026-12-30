/*
 * Rebuilding a restored wallet from its own secret.
 *
 * A wallet restored from a backup that has no backup password (the old
 * "v1" format) could have been changed by anyone able to write the user's
 * backup file: its recovery phrase may be the user's own while a coin's
 * address belongs to someone else, so deposits would go there. Such a
 * wallet keeps only its phrase or private key, its name and its coin list;
 * every address and key is worked out again from that secret, and nothing
 * else of the file is used (its hide settings would let the file's author
 * hide the wallet behind a code of their own).
 *
 * `deriveCoin(phrase, coinDefinition, walletData)` returns the coin as the
 * chain code builds it (cryptoChain getCoin); only its plain address and
 * key fields are kept.
 */
import {stripCoinKeyMaterial} from 'dok-wallet-blockchain-networks/helper/catalogCoin';

const DERIVED_FIELDS = [
  'address',
  'privateKey',
  'publicKey',
  'accountId',
  'extendedPublicKey',
  'extendedPrivateKey',
];

/**
 * The ids of wallets restored together. The vault keeps the keys of a wallet
 * under its id, so an id that comes twice, or that every object has as a name
 * of its own ("__proto__"), would leave a wallet without keys: it gets a new
 * one from `makeId`.
 */
export const createWalletIds = makeId => {
  const used = new Set();
  return id => {
    const isUsable =
      typeof id === 'string' &&
      id.trim() !== '' &&
      !(id in {}) &&
      !used.has(id);
    const own = isUsable ? id : makeId();
    used.add(own);
    return own;
  };
};

const isSecret = value => typeof value === 'string' && value.trim() !== '';

// Plain copies only: a derived coin also carries functions and chain objects.
const plainDeriveAddresses = list =>
  Array.isArray(list)
    ? list
        .filter(item => item && typeof item === 'object')
        .map(item => JSON.parse(JSON.stringify(item)))
    : [];

/**
 * {wallet, rebuiltCoins, skippedCoins}. `wallet` is null when the backup
 * entry has neither a phrase nor a private key. A coin that cannot be
 * derived is left out and counted in skippedCoins.
 */
export const rebuildWalletFromSecret = async (walletData, deriveCoin) => {
  const coins = Array.isArray(walletData?.coins) ? walletData.coins : [];
  const hasPhrase = isSecret(walletData?.phrase);
  const hasKey = isSecret(walletData?.privateKey);
  if (!hasPhrase && !hasKey) {
    return {wallet: null, rebuiltCoins: 0, skippedCoins: coins.length};
  }
  const base = {
    clientId: walletData.clientId,
    walletName: walletData.walletName,
    isBackedup: !!walletData.isBackedup,
    isImported: true,
    ...(hasPhrase
      ? {phrase: walletData.phrase}
      : {
          privateKey: walletData.privateKey,
          chain_name: walletData.chain_name,
          isImportWalletWithPrivateKey: true,
        }),
  };
  const rebuilt = [];
  let skippedCoins = 0;
  for (const coin of coins) {
    const definition = stripCoinKeyMaterial(coin);
    try {
      const derived = await deriveCoin(
        hasPhrase ? walletData.phrase : null,
        definition,
        {
          ...base,
          coins: [],
          // Only decides between the addresses the key itself gives.
          ...(!hasPhrase && {knownAddress: walletData.address}),
        },
      );
      if (!isSecret(derived?.address)) {
        skippedCoins += 1;
        continue;
      }
      const fresh = {...definition};
      DERIVED_FIELDS.forEach(field => {
        if (derived[field] !== undefined && derived[field] !== null) {
          fresh[field] = derived[field];
        }
      });
      fresh.deriveAddresses = plainDeriveAddresses(derived.deriveAddresses);
      rebuilt.push(fresh);
    } catch (e) {
      skippedCoins += 1;
    }
  }
  if (!hasPhrase) {
    // A private-key wallet keeps the address of its own chain's coin.
    const own =
      rebuilt.find(
        coin =>
          coin.chain_name === walletData.chain_name && coin.type !== 'token',
      ) || rebuilt[0];
    if (own) {
      base.address = own.address;
    }
  }
  return {
    wallet: {...base, coins: rebuilt},
    rebuiltCoins: rebuilt.length,
    skippedCoins,
  };
};
