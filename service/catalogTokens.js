/*
 * Tokens of our own coin catalogue (`/list-crypto`, active coins), matched by
 * chain and exact contract, to name a token the wallet does not hold (the
 * WalletConnect preview). Display only: such a token is still not the
 * wallet's, so it is never priced or counted as verified.
 *
 * The catalogue is read once an hour and kept in memory; a read that fails
 * is retried on the next lookup. A lookup never waits more than 3 s for it
 * and never throws.
 */
import {fetchCurrenciesAPI} from 'dok-wallet-blockchain-networks/service/dokApi';

export const CATALOG_TOKENS_TTL_MS = 60 * 60 * 1000;
export const CATALOG_TOKENS_WAIT_MS = 3000;

let cache = null; // {at, coins: Promise<Array>}

export const resetCatalogTokens = () => {
  cache = null;
};

const loadCatalog = () => {
  if (cache && Date.now() - cache.at < CATALOG_TOKENS_TTL_MS) {
    return cache.coins;
  }
  const entry = {at: Date.now()};
  entry.coins = fetchCurrenciesAPI({status: true, ignoreLimit: true}).then(
    resp => (Array.isArray(resp?.data?.data) ? resp.data.data : []),
    () => {
      if (cache === entry) {
        cache = null;
      }
      return [];
    },
  );
  cache = entry;
  return entry.coins;
};

// EVM contracts are hex: any case is the same contract. Other chains'
// addresses (base58 mints, Tron) are compared exactly.
const sameContract = (a, b) => {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (!left || !right) {
    return false;
  }
  return /^0x[0-9a-f]{40}$/i.test(left)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
};

/** {[contract]: {name, symbol, decimals, icon}} for the listed ones. */
export const findCatalogTokens = async ({chainName, contracts}) => {
  const wanted = (Array.isArray(contracts) ? contracts : []).filter(Boolean);
  if (!chainName || !wanted.length) {
    return {};
  }
  let timer;
  const coins = await Promise.race([
    loadCatalog(),
    new Promise(resolve => {
      timer = setTimeout(() => resolve([]), CATALOG_TOKENS_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  const found = {};
  wanted.forEach(contract => {
    const coin = coins.find(
      item =>
        item?.chain_name === chainName &&
        item.type !== 'coin' &&
        sameContract(item.contractAddress, contract),
    );
    const decimals = Number(coin?.decimal);
    if (
      coin?.symbol &&
      coin.decimal !== '' &&
      coin.decimal !== null &&
      Number.isInteger(decimals) &&
      decimals >= 0
    ) {
      found[contract] = {
        name: String(coin.name || ''),
        symbol: String(coin.symbol),
        decimals,
        icon: coin.icon ? String(coin.icon) : null,
      };
    }
  });
  return found;
};
