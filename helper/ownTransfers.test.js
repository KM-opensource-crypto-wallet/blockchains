import {
  groupOwnTransfers,
  sumOwnTransfers,
} from 'dok-wallet-blockchain-networks/helper/ownTransfers';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/ownTransfers.test.js
 */
const part = (from, to, amount) => ({from, to, amount});

describe('sumOwnTransfers', () => {
  it.each([
    ['nothing of this address', [part('a', 'b', '9')], null],
    ['nothing at all', [], null],
    [
      'only the parts of this address',
      [part('a', 'b', '900'), part('a', 'me', '5'), part('c', 'me', '2')],
      part('a', 'me', '7'),
    ],
    [
      'the receiver of the most, of several',
      [part('me', 'b', '1'), part('me', 'c', '30'), part('me', 'd', '2')],
      part('me', 'c', '33'),
    ],
    [
      'the difference of money that goes both ways',
      [part('me', 'b', '10'), part('b', 'me', '4')],
      part('me', 'b', '6'),
    ],
    [
      'more received than sent',
      [part('me', 'b', '4'), part('c', 'me', '10')],
      part('c', 'me', '6'),
    ],
    [
      'a payment to itself, beside one to somebody else',
      [part('me', 'me', '100'), part('me', 'b', '3')],
      part('me', 'b', '3'),
    ],
    [
      'only a payment to itself',
      [part('me', 'me', '100')],
      part('me', 'me', '100'),
    ],
    [
      'amounts longer than a number can hold',
      [
        part('a', 'me', '900719925474099312345'),
        part('a', 'me', '1'),
        part('a', 'me', undefined),
      ],
      part('a', 'me', '900719925474099312346'),
    ],
  ])('gives %s', (_, parts, expected) => {
    expect(sumOwnTransfers(parts, 'me')).toEqual(expected);
  });
});

describe('groupOwnTransfers', () => {
  const read = (items, cutAt) =>
    groupOwnTransfers(items, {
      cutAt,
      address: 'me',
      keyOf: ({hash}) => hash,
      partsOf: item => [item],
      isDone: ({done}) => done,
    }).map(({item, ...row}) => ({hash: item.hash, ...row}));
  const row = (hash, from, to, amount, done = true) => ({
    ...part(from, to, amount),
    hash,
    done,
  });

  it('makes one row of a transaction and leaves out those of others', () => {
    expect(
      read([
        row('1', 'me', 'a', '5'),
        row('2', 'a', 'b', '7'),
        row('1', 'me', 'b', '6'),
        row('3', 'a', 'me', '1'),
      ]),
    ).toEqual([
      {hash: '1', isDone: true, ...part('me', 'b', '11')},
      {hash: '3', isDone: true, ...part('a', 'me', '1')},
    ]);
  });

  // The rest of it is not in the answer, so its sum would be wrong.
  it('leaves out the transaction the answer ends in', () => {
    const items = [row('1', 'me', 'a', '5'), row('2', 'a', 'me', '1')];
    expect(read(items, items[1]).map(({hash}) => hash)).toEqual(['1']);
    expect(read(items, undefined)).toHaveLength(2);
    expect(read([items[1]], items[1])).toHaveLength(1);
  });

  it('counts a payment that did not happen only when none of them did', () => {
    expect(
      read([row('1', 'me', 'a', '5'), row('1', 'me', 'b', '6', false)]),
    ).toEqual([{hash: '1', isDone: true, ...part('me', 'a', '5')}]);
    expect(
      read([row('1', 'me', 'a', '5', false), row('1', 'me', 'b', '6', false)]),
    ).toEqual([{hash: '1', isDone: false, ...part('me', 'b', '11')}]);
  });
});
