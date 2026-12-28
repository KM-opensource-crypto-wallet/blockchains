import {
  getUnreadCoinNote,
  getUnreadCoinsNote,
  getUnreadHistoryNote,
} from 'dok-wallet-blockchain-networks/helper/unreadNotes';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/unreadNotes.test.js
 */
const read = {totalAmount: '1'};
const unread = {...read, isBalanceUnread: true};
const unpriced = {...read, isPriceUnread: true};

it.each([
  ['nothing', [read, read], ''],
  ['nothing for a wallet without coins', [], ''],
  [
    'how many balances are old',
    [read, unread],
    '1 of 2 balances could not be updated. The amounts shown may be wrong.',
  ],
  [
    'that all are old',
    [unread],
    'Your balances could not be updated. The amounts shown may be wrong.',
  ],
  [
    'that the prices are missing',
    [read, unpriced],
    'The prices could not be updated, so values may be old or missing.',
  ],
])('says %s', (_, coins, note) => {
  expect(getUnreadCoinsNote(coins)).toBe(note);
});

it('says it for one coin', () => {
  expect(getUnreadCoinNote(read)).toBe('');
  expect(getUnreadCoinNote(undefined)).toBe('');
  expect(getUnreadCoinNote({...unread, ...unpriced})).toBe(
    'The balance could not be updated. The amount shown may be wrong. The price could not be updated, so the value may be old or missing.',
  );
});

it('says it for the history', () => {
  expect(getUnreadHistoryNote({transactions: []})).toBe('');
  expect(getUnreadHistoryNote({isHistoryUnread: true})).toMatch(
    'could not be loaded',
  );
  expect(
    getUnreadHistoryNote({isHistoryUnread: true, transactions: [{}]}),
  ).toMatch('could not be updated');
});
