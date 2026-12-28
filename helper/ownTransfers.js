import BigNumber from 'bignumber.js';

const sumOf = parts =>
  parts.reduce((sum, {amount}) => sum.plus(amount || 0), new BigNumber(0));

/**
 * What one transaction moved for this wallet: {from, to, amount}, or null when
 * none of its payments is from or to the address. One transaction can hold
 * payments of many people, so the history must never take "the first one".
 * Money that goes both ways counts as the difference.
 *
 * `parts`: [{from, to, amount}] in the smallest unit of the coin that is
 * shown; the caller leaves other coins out.
 */
export const sumOwnTransfers = (parts, address) => {
  const own = parts.filter(({from, to}) => from === address || to === address);
  if (!own.length) {
    return null;
  }
  const received = own.filter(({from}) => from !== address);
  const sent = own.filter(({to}) => to !== address);
  if (!received.length && !sent.length) {
    return {from: address, to: address, amount: sumOf(own).toFixed()};
  }
  const total = sumOf(received).minus(sumOf(sent));
  const isReceived = !sent.length || total.gt(0);
  // Several people on the other side: the one with the most.
  const [main] = [...(isReceived ? received : sent)].sort((a, b) =>
    new BigNumber(b.amount || 0).comparedTo(a.amount || 0),
  );
  return {
    from: isReceived ? main.from : address,
    to: isReceived ? address : main.to,
    amount: total.abs().toFixed(),
  };
};

/**
 * One row per transaction out of a list with one row per payment. `keyOf`
 * names the transaction, `partsOf` gives the [{from, to, amount}] of a row and
 * `isDone` whether it happened: payments that did not count only when none of
 * the transaction did. Returns [{item, isDone, from, to, amount}], in the
 * order of the list, without transactions that are not of this address.
 *
 * `cutAt`: the last row of an answer that is as long as was asked for. The
 * rest of its transaction may be missing, so its sum would be wrong: it is left
 * out, unless it is the only one.
 */
export const groupOwnTransfers = (
  items,
  {address, keyOf, partsOf, isDone = () => true, cutAt},
) => {
  const groups = new Map();
  items.forEach(item => {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) || []), item]);
  });
  if (cutAt && groups.size > 1) {
    groups.delete(keyOf(cutAt));
  }
  return [...groups.values()].flatMap(group => {
    const done = group.filter(isDone);
    const own = sumOwnTransfers(
      (done.length ? done : group).flatMap(partsOf),
      address,
    );
    return own ? [{item: group[0], isDone: !!done.length, ...own}] : [];
  });
};
