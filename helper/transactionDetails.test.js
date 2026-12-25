import {isSettledStatus, withOnChainStatus} from './transactionDetails';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/transactionDetails.test.js
 */
const STAKE = {
  link: '0xabc',
  status: 'PENDING',
  from: '0x1',
  to: '0x2',
  amount: '25',
  totalCourse: '25.00',
  date: '2026-12-22T15:00:00.000Z',
  isCreateStaking: true,
};
const STATUS = {
  isStatusOnly: true,
  link: '0xabc',
  status: 'SUCCESS',
  blockNumber: 100,
  blockTimestamp: '0x6553f100',
  confirmations: 3,
};

describe('isSettledStatus', () => {
  // EVM, Hedera, XRP and Stellar write FAIL, the other chains FAILED.
  it.each(['SUCCESS', 'success', 'FAILED', 'FAIL', 'RETURNED'])(
    'is true for %s',
    status => {
      expect(isSettledStatus(status)).toBe(true);
    },
  );

  it.each(['PENDING', 'QUEUE', 'Unknown', '', undefined, null])(
    'is false for %s',
    status => {
      expect(isSettledStatus(status)).toBe(false);
    },
  );
});

describe('withOnChainStatus', () => {
  it('takes the status and block, and keeps what the page already shows', () => {
    expect(withOnChainStatus(STAKE, STATUS)).toEqual({
      ...STAKE,
      status: 'SUCCESS',
      date: '2023-11-14T22:13:20.000Z',
      blockNumber: 100,
      confirmations: 3,
    });
  });

  it('keeps the date while the transaction is not in a block', () => {
    const pending = {...STATUS, status: 'PENDING', blockTimestamp: null};
    expect(withOnChainStatus(STAKE, pending).date).toBe(STAKE.date);
  });

  it('shows nothing when the page has no payment of its own', () => {
    expect(withOnChainStatus(null, STATUS)).toBeNull();
    expect(withOnChainStatus(undefined, STATUS)).toBeNull();
  });
});
