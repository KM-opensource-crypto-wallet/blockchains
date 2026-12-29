import {
  isHiddenAsSmall,
  isReceivedPayment,
  isSentPayment,
  isSettledStatus,
  withOnChainStatus,
} from './transactionDetails';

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

describe('isHiddenAsSmall', () => {
  const row = extra => ({
    transactionType: 'regular',
    status: 'SUCCESS',
    amount: '0.1',
    ...extra,
  });

  it('hides a payment under 1 dollar', () => {
    expect(isHiddenAsSmall(row(), 2)).toBe(true);
    expect(isHiddenAsSmall(row(), '2')).toBe(true);
    expect(isHiddenAsSmall(row({status: 'FAIL'}), 2)).toBe(true);
  });

  it.each([
    ['one of a dollar or more', row({amount: '0.5'}), 2],
    ['one without a known price', row(), 0],
    ['one whose price is missing', row(), undefined],
    ['one that still waits', row({status: 'PENDING'}), 2],
    ['one behind a waiting one', row({status: 'QUEUE'}), 2],
    ['another kind of transaction', row({transactionType: 'stake'}), 2],
    ['one whose amount is not known', row({amount: undefined}), 2],
  ])('shows %s', (_, transaction, rate) => {
    expect(isHiddenAsSmall(transaction, rate)).toBe(false);
  });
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

describe('sent or received', () => {
  const directionOf = (transaction, coin) => [
    isReceivedPayment(transaction, coin),
    isSentPayment(transaction, coin),
  ];
  const RECEIVED = [true, false];
  const SENT = [false, true];
  const BTC = {
    chain_name: 'bitcoin',
    address: 'bc1qfirst',
    deriveAddresses: [{address: 'bc1qfirst'}, {address: 'bc1qsecond'}],
  };

  it('counts every address of a Bitcoin coin', () => {
    for (const own of ['bc1qfirst', 'bc1qsecond']) {
      expect(directionOf({from: 'x', to: own}, BTC)).toEqual(RECEIVED);
      expect(directionOf({from: own, to: 'x'}, BTC)).toEqual(SENT);
    }
  });

  // There the other address has a history of its own.
  it('goes by the shown address on other networks, in any case', () => {
    const eth = {
      chain_name: 'ethereum',
      address: '0xAb',
      deriveAddresses: [{address: '0xab'}, {address: '0xcd'}],
    };
    expect(directionOf({from: '0xab', to: '0xcd'}, eth)).toEqual(SENT);
    expect(directionOf({from: '0xcd', to: '0xAB'}, eth)).toEqual(RECEIVED);
  });

  it('takes what Lightning says', () => {
    const coin = {chain_name: 'bitcoin_lightning', address: 'spark1me'};
    expect(directionOf({paymentType: 1}, coin)).toEqual(RECEIVED);
    expect(directionOf({paymentType: 0}, coin)).toEqual(SENT);
  });

  it('is neither without an address', () => {
    expect(directionOf({}, BTC)).toEqual([false, false]);
    expect(directionOf(null, null)).toEqual([false, false]);
  });
});
