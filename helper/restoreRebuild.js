/*
 * Rebuilding a restored wallet from its own secret.
 *
 * A wallet restored from a backup that has no backup password (the old
 * "v1" format) could have been changed by anyone able to write the user's
 * backup file: its recovery phrase may be the user's own while a coin's
 * address belongs to someone else, so deposits would go there. Such a
 * wallet keeps only its phrase or private key, its name and its coin list;
 * every address and key is worked out again from that secret, listed coins
 * are described by the coin list, and nothing
 * else of the file is used (its hide settings would let the file's author
 * hide the wallet behind a code of their own).
 *
 * `deriveCoin(phrase, coinDefinition, walletData)` returns the coin as the
 * chain code builds it (cryptoChain getCoin); only its plain address and
 * key fields are kept.
 */
import {v4} from 'uuid';
import {CHAIN_CONFIG} from 'dok-wallet-blockchain-networks/config/config';
import {
  sanitizeCatalogCoin,
  stripCoinKeyMaterial,
} from 'dok-wallet-blockchain-networks/helper/catalogCoin';
import {sameContract} from 'dok-wallet-blockchain-networks/helper/tokenTicker';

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
export const createWalletIds = (makeId, taken = []) => {
  const used = new Set(taken);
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

const secretOf = wallet => {
  if (isSecret(wallet?.phrase)) {
    return `phrase:${wallet.phrase}`;
  }
  return isSecret(wallet?.privateKey)
    ? `key:${wallet.chain_name}:${wallet.privateKey}`
    : null;
};

/**
 * Older versions could write one wallet into the backup twice (same id, same
 * phrase or key). Only the first is kept: a new backup updates that one.
 */
export const withoutCopies = wallets =>
  wallets.filter((wallet, index) => {
    const secret = secretOf(wallet);
    return !(
      secret &&
      wallet.clientId &&
      wallets
        .slice(0, index)
        .some(
          earlier =>
            earlier?.clientId === wallet.clientId &&
            secretOf(earlier) === secret,
        )
    );
  });

// The networks whose own coin the config does not name.
const OWN_TICKERS = {
  bitcoin_legacy: 'BTC',
  bitcoin_segwit: 'BTC',
  bitcoin_taproot: 'BTC',
  bitcoin_lightning: 'BTC',
  litecoin: 'LTC',
  dogecoin: 'DOGE',
  bitcoin_cash: 'BCH',
  thorchain: 'RUNE',
  cardano: 'ADA',
  filecoin: 'FIL',
  zcash: 'ZEC',
};

// The ticker of the network's own coin.
const getOwnTicker = chain_name => {
  const {add_token, wallet_connect} = CHAIN_CONFIG[chain_name] ?? {};
  return (
    add_token?.chain_symbol ?? wallet_connect?.symbol ?? OWN_TICKERS[chain_name]
  );
};

/**
 * A coin of the backup as the coin list has it, or null. Only a token with a
 * contract is paid as a token; all else moves the network's own coin, whatever
 * the backup calls it. So a token without a contract is left out, and the
 * network's own coin and listed tokens are described by the list. Without an
 * entry there, the own coin must at least have the ticker of its network, and
 * a token of the user stays as it is. No two coins get one id: a refresh puts
 * its answers back by id.
 */
const readBackupCoin = (coin, listedCoins, idOf) => {
  const {contractAddress, ...rest} = coin || {};
  const {chain_name} = rest;
  const isToken = rest.type === 'token';
  if (isToken && !isSecret(contractAddress)) {
    return null;
  }
  const listed = listedCoins.find(
    item =>
      item?.chain_name === chain_name &&
      (isToken
        ? item.type === 'token' &&
          sameContract(item.contractAddress, contractAddress, chain_name)
        : item.type === 'coin'),
  );
  if (listed) {
    return {...rest, ...sanitizeCatalogCoin(listed)};
  }
  const ownTicker = getOwnTicker(chain_name);
  if (
    !isToken &&
    ownTicker &&
    String(rest.symbol).toUpperCase() !== ownTicker.toUpperCase()
  ) {
    return null;
  }
  return {...rest, ...(isToken && {contractAddress}), _id: idOf(rest._id)};
};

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
 * derived is left out and counted in skippedCoins. `listedCoins`: the entries
 * of the coin list.
 */
export const rebuildWalletFromSecret = async (
  walletData,
  deriveCoin,
  listedCoins = [],
) => {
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
  const idOf = createWalletIds(
    v4,
    listedCoins.map(item => item?._id),
  );
  let skippedCoins = 0;
  for (const coin of coins) {
    const definition = readBackupCoin(
      stripCoinKeyMaterial(coin),
      listedCoins,
      idOf,
    );
    if (!definition) {
      skippedCoins += 1;
      continue;
    }
    if (
      rebuilt.some(
        other =>
          other.chain_name === definition.chain_name &&
          other.contractAddress === definition.contractAddress,
      )
    ) {
      continue;
    }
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
