/*
 * Which coins a payment of a Bitcoin-style chain spends, and what happens to
 * its change (pure). A coin is {value (smallest units), fromAddress, …}.
 */

// Below this an output is dust and nodes refuse the whole transaction. From
// the nodes' own sources: Bitcoin and Bitcoin Cash 546, Litecoin ten times as
// much, Dogecoin 0.01 DOGE (its "soft" limit).
const DUST_LIMITS = {litecoin: 5460n, dogecoin: 1000000n};
const DEFAULT_DUST_LIMIT = 546n;

export const getDustLimit = chain_name =>
  DUST_LIMITS[chain_name] ?? DEFAULT_DUST_LIMIT;

// An inscription or a rune usually sits on a coin of at most this size.
const INSCRIPTION_COIN_MAX = {
  bitcoin: 10000n,
  bitcoin_legacy: 10000n,
  bitcoin_segwit: 10000n,
  bitcoin_taproot: 10000n,
};

/**
 * What is left after amount and fee: `change` goes back to the wallet; a rest
 * too small to send is added to the fee (`extraFee`).
 */
export const splitChange = (rest, chain_name) => {
  const left = BigInt(rest);
  if (left <= 0n) {
    return {change: 0n, extraFee: 0n};
  }
  return left < getDustLimit(chain_name)
    ? {change: 0n, extraFee: left}
    : {change: left, extraFee: 0n};
};

export const sumCoins = coins =>
  coins.reduce((sum, coin) => sum + BigInt(coin.value), 0n);

const byValue = (a, b) => {
  const difference = BigInt(b.value) - BigInt(a.value);
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
};

// The first coins that are enough together, or null.
const takeUntil = (coins, needed) => {
  const taken = [];
  let total = 0n;
  for (const coin of coins) {
    if (total >= needed) {
      break;
    }
    taken.push(coin);
    total += BigInt(coin.value);
  }
  return total >= needed ? taken : null;
};

const groupByAddress = coins => {
  const groups = new Map();
  coins.forEach(coin => {
    groups.set(coin.fromAddress, [
      ...(groups.get(coin.fromAddress) || []),
      coin,
    ]);
  });
  return [...groups.values()];
};

// Smallest first: a coin that is not needed stays where it is.
const withoutSpare = (coins, needed) => {
  let total = sumCoins(coins);
  return [...coins]
    .reverse()
    .filter(coin => {
      if (total - BigInt(coin.value) < needed) {
        return true;
      }
      total -= BigInt(coin.value);
      return false;
    })
    .reverse();
};

const pickFrom = (coins, needed) => {
  const target = BigInt(needed);
  const sorted = [...coins].sort(byValue);
  const single = sorted.filter(coin => BigInt(coin.value) >= target).pop();
  if (single) {
    return [single];
  }
  const groups = groupByAddress(sorted);
  const [ofOneAddress] = groups
    .map(group => takeUntil(group, target))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length);
  if (ofOneAddress) {
    return ofOneAddress;
  }
  const richestFirst = groups
    .map(group => ({group, total: sumCoins(group)}))
    .sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0))
    .flatMap(({group}) => group);
  const taken = takeUntil(richestFirst, target);
  return taken ? withoutSpare(taken.sort(byValue), target) : [];
};

/**
 * The coins for a payment that needs `needed` (amount and fee), or [] when all
 * together are not enough. Every coin costs fee, and coins of several addresses
 * in one payment show that these addresses belong together, so:
 *   1. one coin, the smallest that is enough;
 *   2. else the coins of one address, where the fewest are needed;
 *   3. else address by address, the one with the most money first.
 * Coins that may hold an inscription are taken only when the others are not
 * enough.
 */
export const pickCoins = (coins, needed, chain_name) => {
  const largest = INSCRIPTION_COIN_MAX[chain_name] ?? 0n;
  const picked = pickFrom(
    coins.filter(({value}) => BigInt(value) > largest),
    needed,
  );
  return picked.length ? picked : pickFrom(coins, needed);
};

/**
 * The payment an estimate is made of, before its fee is known: the coins the
 * send will take at this rate, and whether change comes back, so that the fee
 * shown fits what is signed. `sizeOf(coinCount, hasChange)` is its size; the
 * `size` returned times the rate is the fee.
 *
 * A coin worth less than its own part of the fee never helps, it only makes
 * the payment dearer. When the others do not cover amount and fee, only they
 * are spent, and `spendable` says what they hold (the caller lowers the
 * amount to it). `sendsAll` (Max) spends every coin. `isPicked`: coins the
 * user picked by hand; when they are short of the fee all of them go.
 *
 * Returns {picked, size, change, paid, spendable?}.
 */
export const pickCoinsForEstimate = ({
  coins,
  amount,
  feeRate,
  chain_name,
  sizeOf,
  sendsAll,
  isPicked,
}) => {
  const target = BigInt(amount);
  const feeOf = (count, hasChange) =>
    BigInt(Math.ceil(sizeOf(count, hasChange) * feeRate));
  const withoutChange = picked => ({
    picked,
    size: sizeOf(picked.length, false),
    change: 0n,
    paid: sumCoins(picked),
  });
  if (sendsAll) {
    return withoutChange(coins);
  }
  const coinCost = feeOf(2, false) - feeOf(1, false);
  const useful = coins.filter(({value}) => BigInt(value) > coinCost);
  let count = 1;
  for (;;) {
    const picked = pickCoins(useful, target + feeOf(count, false), chain_name);
    if (!picked.length) {
      break;
    }
    if (picked.length <= count) {
      const rest = sumCoins(picked) - target;
      const withChange = sizeOf(picked.length, true);
      if (rest - feeOf(picked.length, true) >= getDustLimit(chain_name)) {
        return {picked, size: withChange, change: rest, paid: target};
      }
      // Too little for change and what it costs: all of it is the fee.
      const plan = withoutChange(picked);
      const affordable = Math.floor(Number(rest) / feeRate);
      return {
        ...plan,
        size: Math.max(plan.size, Math.min(withChange, affordable)),
      };
    }
    count = picked.length;
  }
  if (isPicked || !useful.length) {
    return withoutChange(coins);
  }
  return {...withoutChange(useful), spendable: sumCoins(useful)};
};
