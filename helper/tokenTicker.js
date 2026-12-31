/*
 * Whether a token may be priced by its ticker (pure, never throws).
 *
 * Prices are looked up by ticker. Anyone can create a token and give it the
 * ticker of a listed coin, so a token whose ticker belongs to a listed coin
 * of the SAME network, but which is not that coin (another contract, or the
 * ticker of the network's own coin), gets no price and is marked as
 * unverified. A token with a ticker that is not listed on its network is
 * priced as before.
 */
import {Address} from '@ton/core';
import {isEVMChain} from 'dok-wallet-blockchain-networks/helper';

const upper = value =>
  typeof value === 'string' ? value.trim().toUpperCase() : '';

// TON writes one account in several ways (EQ…, UQ…, 0:…).
const tonAccountOf = text => {
  try {
    return Address.parse(text).toRawString();
  } catch (e) {
    return text;
  }
};

export const sameContract = (a, b, chain_name) => {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  if (chain_name === 'ton') {
    return tonAccountOf(a.trim()) === tonAccountOf(b.trim());
  }
  // EVM addresses are the same in any letter case; other chains are not.
  return isEVMChain(chain_name)
    ? a.trim().toLowerCase() === b.trim().toLowerCase()
    : a.trim() === b.trim();
};

/**
 * True when `coin` is a token that uses the ticker of a listed coin of its
 * network without being that coin. `listedCoins` are coin-list entries
 * (never the user's own added tokens).
 */
export const isTickerTakenByListedCoin = (coin, listedCoins) => {
  const ticker = upper(coin?.symbol);
  if (!ticker || !coin?.contractAddress || !Array.isArray(listedCoins)) {
    return false;
  }
  const sameTicker = listedCoins.filter(
    listed =>
      listed &&
      listed.chain_name === coin.chain_name &&
      upper(listed.symbol) === ticker,
  );
  if (!sameTicker.length) {
    return false;
  }
  // Never by `_id`: only the contract says which token it is.
  return !sameTicker.some(listed =>
    sameContract(listed.contractAddress, coin.contractAddress, coin.chain_name),
  );
};
