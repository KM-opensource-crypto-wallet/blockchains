/**
 * The app's own record of a payment it signed, used by "Speed up".
 *
 *   npx jest dok-wallet-blockchain-networks/helper/pendingPayment.test.js
 */
import {
  findSavedPendingPayment,
  getLocallySignedEvmTransaction,
  isPendingPaymentRecord,
  isSamePendingPayment,
  needsSpeedUpCheck,
  rememberLocallySignedEvmTransaction,
  toPendingPaymentRecord,
} from 'dok-wallet-blockchain-networks/helper/pendingPayment';

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const HASH = '0x' + 'ab'.repeat(32);

describe('toPendingPaymentRecord', () => {
  it('keeps from, to, value, data and nonce in a storable form', () => {
    expect(
      toPendingPaymentRecord({
        from: FROM,
        to: TO,
        value: 1000000000000000000n,
        data: '0x',
        nonce: 7,
        gasLimit: 21000n,
      }),
    ).toEqual({
      from: FROM,
      to: TO,
      value: '1000000000000000000',
      data: '0x',
      nonce: 7,
    });
  });

  it('reads a missing data field as empty', () => {
    expect(
      toPendingPaymentRecord({from: FROM, to: TO, value: 0n, nonce: 0}).data,
    ).toBe('0x');
  });

  it.each([
    [{to: TO, value: 1n, nonce: 1}],
    [{from: FROM, value: 1n, nonce: 1}],
    [{from: FROM, to: null, value: 1n, nonce: 1}],
    [{from: FROM, to: TO, nonce: 1}],
    [{from: FROM, to: TO, value: 'abc', nonce: 1}],
    [{from: FROM, to: TO, value: 1n}],
    [{from: FROM, to: TO, value: 1n, nonce: -1}],
    [null],
    [undefined],
  ])('gives no record for %p', tx => {
    expect(toPendingPaymentRecord(tx)).toBeNull();
  });
});

describe('isPendingPaymentRecord', () => {
  it('recognises a stored record and nothing else', () => {
    const record = toPendingPaymentRecord({
      from: FROM,
      to: TO,
      value: 5n,
      nonce: 3,
    });
    expect(isPendingPaymentRecord(JSON.parse(JSON.stringify(record)))).toBe(
      true,
    );
    expect(isPendingPaymentRecord({...record, value: 'x'})).toBe(false);
    expect(isPendingPaymentRecord({...record, nonce: '3'})).toBe(false);
    expect(isPendingPaymentRecord({...record, to: undefined})).toBe(false);
    expect(isPendingPaymentRecord(null)).toBe(false);
    expect(isPendingPaymentRecord('record')).toBe(false);
  });
});

describe('isSamePendingPayment', () => {
  const saved = {from: FROM, to: TO, value: '10', data: '0xA9059CBB', nonce: 4};

  it('matches the same payment whatever the letter case or number form', () => {
    expect(
      isSamePendingPayment(saved, {
        from: FROM.toUpperCase().replace('0X', '0x'),
        to: TO,
        value: 10n,
        data: '0xa9059cbb',
        nonce: '4',
      }),
    ).toBe(true);
  });

  it.each([
    ['receiver', {to: FROM}],
    ['amount', {value: '11'}],
    ['data', {data: '0x'}],
    ['nonce', {nonce: 5}],
    ['sender', {from: TO}],
  ])('does not match when the %s differs', (name, change) => {
    expect(isSamePendingPayment(saved, {...saved, ...change})).toBe(false);
  });

  it('does not match a missing side', () => {
    expect(isSamePendingPayment(saved, null)).toBe(false);
    expect(isSamePendingPayment(undefined, saved)).toBe(false);
  });
});

describe('findSavedPendingPayment', () => {
  const sent = {from: FROM, to: TO, value: '10', data: '0x', nonce: 4};
  const pending = {
    key_eth: [{hash: '0x' + 'cd'.repeat(32), date: 'd'}],
    key_usdt: [{hash: HASH, date: 'd', sent}],
    broken: 'not a list',
  };

  it('finds the record saved with that hash', () => {
    expect(findSavedPendingPayment(pending, HASH)).toEqual(sent);
    expect(findSavedPendingPayment(pending, HASH.toUpperCase())).toEqual(sent);
  });

  it('gives nothing for a transaction saved without a record or not saved', () => {
    expect(findSavedPendingPayment(pending, '0x' + 'cd'.repeat(32))).toBeNull();
    expect(findSavedPendingPayment(pending, '0x' + 'ef'.repeat(32))).toBeNull();
    expect(findSavedPendingPayment(null, HASH)).toBeNull();
    expect(findSavedPendingPayment(pending, undefined)).toBeNull();
  });

  it('gives nothing when the stored record is not a full one', () => {
    expect(
      findSavedPendingPayment({k: [{hash: HASH, sent: {to: TO}}]}, HASH),
    ).toBeNull();
  });
});

describe('needsSpeedUpCheck', () => {
  const fromNode = {extraPendingTransactionData: {isLocallyVerified: false}};
  const fromApp = {extraPendingTransactionData: {isLocallyVerified: true}};

  it('asks for a check only when the details come from the network', () => {
    expect(needsSpeedUpCheck(fromNode, false)).toBe(true);
    expect(needsSpeedUpCheck({extraPendingTransactionData: {}}, false)).toBe(
      true,
    );
    expect(needsSpeedUpCheck(fromApp, false)).toBe(false);
  });

  it('never asks for a Cancel or when there is no transaction', () => {
    expect(needsSpeedUpCheck(fromNode, true)).toBe(false);
    expect(needsSpeedUpCheck(null, false)).toBe(false);
  });
});

describe('locally signed transactions', () => {
  it('keeps what was signed under its hash', () => {
    rememberLocallySignedEvmTransaction({
      hash: HASH,
      from: FROM,
      to: TO,
      value: 12n,
      data: '0x',
      nonce: 9,
    });
    expect(getLocallySignedEvmTransaction(HASH)).toEqual({
      from: FROM,
      to: TO,
      value: '12',
      data: '0x',
      nonce: 9,
    });
  });

  it('keeps nothing for a transaction it cannot read or that has no hash', () => {
    rememberLocallySignedEvmTransaction({hash: '0x01', to: TO});
    rememberLocallySignedEvmTransaction({
      from: FROM,
      to: TO,
      value: 1n,
      nonce: 1,
    });
    rememberLocallySignedEvmTransaction(null);
    expect(getLocallySignedEvmTransaction('0x01')).toBeNull();
    expect(getLocallySignedEvmTransaction(undefined)).toBeNull();
    expect(getLocallySignedEvmTransaction('0x' + 'ef'.repeat(32))).toBeNull();
  });

  it('keeps a limited number, dropping the oldest', () => {
    for (let i = 0; i < 60; i++) {
      rememberLocallySignedEvmTransaction({
        hash: `0xlimit${i}`,
        from: FROM,
        to: TO,
        value: 1n,
        nonce: i,
      });
    }
    expect(getLocallySignedEvmTransaction('0xlimit0')).toBeNull();
    expect(getLocallySignedEvmTransaction('0xlimit59')).not.toBeNull();
  });
});
