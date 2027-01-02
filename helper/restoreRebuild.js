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

export const pickDerivedFields = derived =>
  Object.fromEntries(
    DERIVED_FIELDS.filter(
      field => derived[field] !== undefined && derived[field] !== null,
    ).map(field => [field, derived[field]]),
  );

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

const listOf = value => (Array.isArray(value) ? value : []);

const isSameCoinOf = (a, b) =>
  a?.chain_name === b?.chain_name &&
  (a?.type === 'token') === (b?.type === 'token') &&
  (a?.type !== 'token' ||
    sameContract(a.contractAddress, b.contractAddress, a.chain_name));

const isAddress = item => item !== null && typeof item === 'object';

// The coins of `first`, then what only `second` has: whole coins, and in a coin
// both have, addresses.
const joinCoins = (first, second) => {
  const joined = [...listOf(first)];
  for (const coin of listOf(second)) {
    const index = joined.findIndex(item => isSameCoinOf(item, coin));
    const known = listOf(joined[index]?.deriveAddresses).filter(isAddress);
    const added = listOf(coin?.deriveAddresses).filter(
      item =>
        isAddress(item) && !known.some(({address}) => address === item.address),
    );
    if (index === -1) {
      joined.push(coin);
    } else if (added.length) {
      joined[index] = {
        ...joined[index],
        deriveAddresses: [...known, ...added],
      };
    }
  }
  return joined;
};

/**
 * Older versions could write one wallet into the backup twice (same id, same
 * phrase or key), each time with the coins it had then. It comes back once: as
 * the first, which a new backup updates, with the coins and addresses that only
 * the other has.
 */
export const joinCopies = wallets =>
  wallets.reduce((joined, wallet) => {
    const secret = secretOf(wallet);
    const index =
      secret && wallet.clientId
        ? joined.findIndex(
            earlier =>
              earlier?.clientId === wallet.clientId &&
              secretOf(earlier) === secret,
          )
        : -1;
    if (index === -1) {
      joined.push(wallet);
    } else {
      joined[index] = {
        ...joined[index],
        coins: joinCoins(joined[index].coins, wallet.coins),
      };
    }
    return joined;
  }, []);

/**
 * The wallets of a backup, each with an id of its own: the restore page picks
 * them, and says which ones are already here, by id. An id that comes once
 * stays, unless another wallet has it here. Of the wallets that share one, or
 * have none, one whose phrase or key is known (`existing`: the wallets in the
 * app) gets the id it has there; so one that was deleted can be restored
 * although the other is still here. The first of the others keeps the id when
 * nobody has it.
 */
export const readBackupWallets = (wallets, existing = [], makeId = v4) => {
  const entries = joinCopies(listOf(wallets));
  const isKnown = wallet => secretOf(wallet) && wallet.clientId;
  const isOfAnother = entry =>
    isKnown(entry) &&
    listOf(existing).some(
      wallet =>
        isKnown(wallet) &&
        wallet.clientId === entry.clientId &&
        secretOf(wallet) !== secretOf(entry),
    );
  const isOwnId = entry =>
    isSecret(entry.clientId) &&
    entries.filter(item => item.clientId === entry.clientId).length === 1 &&
    !isOfAnother(entry);
  const unique = entries.filter(isOwnId);
  const knownIds = new Map(
    [...unique, ...listOf(existing)]
      .filter(isKnown)
      .map(wallet => [secretOf(wallet), wallet.clientId]),
  );
  const idOf = createWalletIds(
    makeId,
    [...unique, ...listOf(existing)].map(wallet => wallet?.clientId),
  );
  return joinCopies(
    entries.map(entry =>
      isOwnId(entry)
        ? entry
        : {
            ...entry,
            clientId: knownIds.get(secretOf(entry)) ?? idOf(entry.clientId),
          },
    ),
  );
};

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

// The decimals of the network's own coin. EVM networks: always 18.
const OWN_DECIMALS = {
  bitcoin: 8,
  bitcoin_legacy: 8,
  bitcoin_segwit: 8,
  bitcoin_taproot: 8,
  bitcoin_lightning: 8,
  litecoin: 8,
  dogecoin: 8,
  bitcoin_cash: 8,
  tron: 6,
  solana: 9,
  cosmos: 6,
  polkadot: 10,
  tezos: 6,
  thorchain: 8,
  stellar: 7,
  ripple: 6,
  ton: 9,
  aptos: 8,
  hedera: 8,
  cardano: 6,
  filecoin: 18,
  zcash: 8,
};

const getOwnDecimal = chain_name =>
  CHAIN_CONFIG[chain_name]?.is_evm ? 18 : OWN_DECIMALS[chain_name];

/**
 * A coin of the backup as the coin list has it, or null. Only a token with a
 * contract is paid as a token; all else moves the network's own coin, whatever
 * the backup calls it. So a token without a contract is left out, and the
 * network's own coin and listed tokens are described by the list. Without an
 * entry there, an own coin with another ticker (an old one, or a wrong one)
 * gets the ticker of its network. Its decimals come from the network too: they
 * turn the balance into the number on the screen. A token of the user stays as
 * it is. No two coins get one id: a refresh puts its answers back by id.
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
  const ownTicker = isToken ? null : getOwnTicker(chain_name);
  const ownDecimal = isToken ? null : getOwnDecimal(chain_name);
  const hasOtherTicker =
    ownTicker && String(rest.symbol).toUpperCase() !== ownTicker.toUpperCase();
  return {
    ...rest,
    ...(isToken && {contractAddress}),
    ...(ownDecimal && {decimal: ownDecimal}),
    // Its name and icon belong to the ticker it had.
    ...(hasOtherTicker && {
      symbol: ownTicker,
      name: ownTicker,
      icon: undefined,
    }),
    _id: idOf(rest._id),
  };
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
    if (rebuilt.some(other => isSameCoinOf(other, definition))) {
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
      rebuilt.push({
        ...definition,
        ...pickDerivedFields(derived),
        deriveAddresses: plainDeriveAddresses(derived.deriveAddresses),
      });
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
