/**
 * Which coins a Bitcoin-style payment spends: as few as possible, from as few
 * addresses as possible, and a rest too small to send goes to the fee.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/bitcoinCoins.test.js
 */
import {
  getDustLimit,
  pickCoins,
  pickCoinsForEstimate,
  splitChange,
  sumCoins,
} from 'dok-wallet-blockchain-networks/helper/bitcoinCoins';

const coin = (fromAddress, value, id = `${fromAddress}-${value}`) => ({
  fromAddress,
  value,
  id,
});
const ids = coins => coins.map(({id}) => id).sort();

describe('pickCoins', () => {
  it('takes one coin when one is enough, and leaves a tiny one of another address alone', () => {
    const coins = [coin('a', 600), coin('b', 100000000)];
    expect(ids(pickCoins(coins, 50000000))).toEqual(['b-100000000']);
  });

  it('takes the smallest coin that is enough', () => {
    const coins = [coin('a', 9000), coin('b', 5000), coin('c', 4000)];
    expect(ids(pickCoins(coins, 4500))).toEqual(['b-5000']);
    expect(ids(pickCoins(coins, 5000))).toEqual(['b-5000']);
  });

  it('takes the coins of one address before it joins two', () => {
    const coins = [
      coin('a', 7000),
      coin('b', 4000, 'b1'),
      coin('b', 4000, 'b2'),
      coin('b', 4000, 'b3'),
      coin('c', 5000),
      coin('c', 3000),
    ];
    // Both b and c are enough; c and b need two coins each for 8000.
    const picked = pickCoins(coins, 8000);
    expect(picked).toHaveLength(2);
    expect(new Set(picked.map(item => item.fromAddress)).size).toBe(1);
    // Three coins of b, though a and c together would do.
    expect(ids(pickCoins(coins, 11000))).toEqual(['b1', 'b2', 'b3']);
  });

  it('joins as few addresses as it can, without coins it does not need', () => {
    const coins = [
      coin('a', 600),
      coin('a', 1000),
      coin('b', 8000),
      coin('b', 700),
      coin('c', 5000),
    ];
    expect(ids(pickCoins(coins, 12000))).toEqual(['b-8000', 'c-5000']);
  });

  it('takes everything for everything, and nothing when it is not enough', () => {
    const coins = [coin('a', 600), coin('b', 8000), coin('c', 5000)];
    expect(pickCoins(coins, 13600)).toHaveLength(3);
    expect(pickCoins(coins, 13601)).toEqual([]);
    expect(pickCoins([], 1)).toEqual([]);
  });

  it('leaves Bitcoin coins of an inscription’s size alone while others are enough', () => {
    const coins = [coin('a', 546), coin('a', 10000), coin('a', 90000)];
    expect(ids(pickCoins(coins, 5000, 'bitcoin_taproot'))).toEqual(['a-90000']);
    expect(ids(pickCoins(coins, 95000, 'bitcoin'))).toEqual([
      'a-10000',
      'a-90000',
    ]);
    expect(ids(pickCoins(coins, 5000, 'dogecoin'))).toEqual(['a-10000']);
  });

  it('reads values that come as text, also large ones', () => {
    const coins = [coin('a', '9007199254740993'), coin('a', '1')];
    expect(sumCoins(pickCoins(coins, '9007199254740994'))).toBe(
      9007199254740994n,
    );
  });

  it('changes nothing in the list it gets', () => {
    const coins = [coin('a', 1), coin('b', 3), coin('c', 2)];
    pickCoins(coins, 5);
    expect(coins.map(({value}) => value)).toEqual([1, 3, 2]);
  });
});

describe('pickCoinsForEstimate', () => {
  // 110 bytes for one coin, 68 for each more, 31 for the change.
  const sizeOf = (count, hasChange) => 42 + 68 * count + (hasChange ? 31 : 0);
  const estimate = (coins, amount, extra) =>
    pickCoinsForEstimate({
      coins,
      amount,
      feeRate: 10,
      chain_name: 'bitcoin',
      sizeOf,
      ...extra,
    });
  const many = (count, value) =>
    Array.from({length: count}, (_, i) => coin('a', value, `a${i}`));

  it('counts the fee: the coin that is enough only without it is not taken alone', () => {
    const coins = [coin('a', 20000), coin('b', 50000)];
    expect(ids(estimate(coins, 19900).picked)).toEqual(['b-50000']);
    expect(ids(estimate(coins, 18000).picked)).toEqual(['a-20000']);
  });

  it('counts the fee of every coin it takes', () => {
    const {picked, size} = estimate(many(4, 5000), 9000);
    expect(picked).toHaveLength(3);
    expect(size).toBe(sizeOf(3, true));
  });

  it('leaves the change out when it is too small to send', () => {
    // 10000 - 8044 - 1410 is 546, 8045 leaves one less.
    expect(estimate([coin('a', 10000)], 8044)).toMatchObject({
      size: 141,
      change: 1956n,
      paid: 8044n,
    });
    expect(estimate([coin('a', 10000)], 8045)).toMatchObject({
      size: 141,
      change: 0n,
      paid: 10000n,
    });
    // The 1205 left pay the fee, not more: the amount is not lowered.
    expect(estimate([coin('a', 10000)], 8795).size).toBe(120);
    expect(estimate([coin('a', 10000)], 8900).size).toBe(110);
  });

  it('takes all coins for Max', () => {
    const coins = [coin('a', 600), coin('b', 8000), coin('c', 5000)];
    const {picked, size, change} = estimate(coins, 13600, {sendsAll: true});
    expect(picked).toHaveLength(3);
    expect(size).toBe(sizeOf(3, false));
    expect(change).toBe(0n);
  });

  // 680 for each coin: one of 600 only makes the payment dearer.
  it('takes no coin that costs more than it brings', () => {
    const coins = [coin('b', 100000), ...many(40, 600)];
    const {picked, size, spendable} = estimate(coins, 98900);
    expect(ids(picked)).toEqual(['b-100000']);
    expect(size).toBe(110);
    expect(spendable).toBeUndefined();
  });

  it('says what the useful coins hold when they are short of the fee', () => {
    const coins = [coin('b', 100000), ...many(40, 600)];
    for (const amount of [99500, 110000]) {
      const {picked, spendable} = estimate(coins, amount);
      expect(ids(picked)).toEqual(['b-100000']);
      expect(spendable).toBe(100000n);
    }
    expect(estimate([coin('b', 100000)], 99500).spendable).toBe(100000n);
  });

  it('takes all the picked ones, or all tiny ones, when they are short', () => {
    const coins = [coin('b', 100000), ...many(2, 600)];
    const byHand = estimate(coins, 99500, {isPicked: true});
    expect(byHand.picked).toHaveLength(3);
    expect(byHand.spendable).toBeUndefined();
    expect(estimate(many(3, 600), 1000).picked).toHaveLength(3);
  });
});

describe('splitChange', () => {
  it.each([
    ['bitcoin', 545, 546],
    ['bitcoin_taproot', 545, 546],
    ['bitcoin_cash', 545, 546],
    ['litecoin', 5459, 5460],
    ['dogecoin', 999999, 1000000],
  ])('%s: a rest of %i goes to the fee, %i comes back', (chain, low, high) => {
    expect(getDustLimit(chain)).toBe(BigInt(high));
    expect(splitChange(low, chain)).toEqual({
      change: 0n,
      extraFee: BigInt(low),
    });
    expect(splitChange(high, chain)).toEqual({
      change: BigInt(high),
      extraFee: 0n,
    });
  });

  it('nothing left, or less than nothing, is neither', () => {
    expect(splitChange(0, 'bitcoin')).toEqual({change: 0n, extraFee: 0n});
    expect(splitChange(-5, 'bitcoin')).toEqual({change: 0n, extraFee: 0n});
  });
});
