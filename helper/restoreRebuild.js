/*
 * Rebuilding a restored wallet from its own secret.
 *
 * A wallet restored from a backup that has no backup password (the old
 * "v1" format) could have been changed by anyone able to write the user's
 * backup file: its recovery phrase may be the user's own while a coin's
 * address belongs to someone else, so deposits would go there. Such a
 * wallet keeps only its phrase or private key and its coin list; every
 * address and key is worked out again from that secret.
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
  const base = {...walletData};
  // Address material the backup brought along is never reused, nor its
  // connected sites (which site gets which address); sites connect again.
  delete base.chain_existing_coin;
  delete base.selectedNft;
  delete base.session;
  delete base.walletData;
  if (!hasPhrase) {
    // Worked out again from the private key.
    delete base.address;
  }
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
