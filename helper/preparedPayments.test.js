/**
 * Prepared Lightning payments are kept per wallet, recipient and amount,
 * each with one key that makes a repeated send safe.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/preparedPayments.test.js
 */
import {
  createPreparedPayments,
  isLightningRefusal,
} from 'dok-wallet-blockchain-networks/helper/preparedPayments';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('createPreparedPayments', () => {
  const walletA = 'hash of A';
  const walletB = 'hash of B';

  it('returns only the payment prepared for the same wallet, recipient and amount', () => {
    const prepared = createPreparedPayments();
    prepared.remember(walletA, 'lnbc1', '0.001', {id: 'a'});
    expect(prepared.find(walletA, 'lnbc1', '0.001').response).toEqual({
      id: 'a',
    });
    expect(prepared.find(walletA, 'lnbc1', '0.002')).toBeUndefined();
    expect(prepared.find(walletA, 'lnbc2', '0.001')).toBeUndefined();
    expect(prepared.find(walletB, 'lnbc1', '0.001')).toBeUndefined();
  });

  it('is not replaced by a later estimate for another wallet or amount', () => {
    const prepared = createPreparedPayments();
    prepared.remember(walletA, 'lnbc1', '0.001', {id: 'mine'});
    prepared.remember(walletB, 'lnbc9', '5', {id: 'other wallet'});
    prepared.remember(walletA, 'lnbc1', '0.5', {id: 'other amount'});
    expect(prepared.find(walletA, 'lnbc1', '0.001').response).toEqual({
      id: 'mine',
    });
  });

  it('keeps one repeat-safe key while the same payment is re-estimated', () => {
    const prepared = createPreparedPayments();
    prepared.remember(walletA, 'lnbc1', '0.001', {id: 'first'});
    const {idempotencyKey} = prepared.find(walletA, 'lnbc1', '0.001');
    expect(idempotencyKey).toMatch(UUID);
    prepared.remember(walletA, 'lnbc1', '0.001', {id: 'refreshed'});
    const again = prepared.find(walletA, 'lnbc1', '0.001');
    expect(again.response).toEqual({id: 'refreshed'});
    expect(again.idempotencyKey).toBe(idempotencyKey);
  });

  it('gives a new key once a payment has been forgotten', () => {
    const prepared = createPreparedPayments();
    prepared.remember(walletA, 'lnbc1', '0.001', {});
    const first = prepared.find(walletA, 'lnbc1', '0.001').idempotencyKey;
    prepared.forget(walletA, 'lnbc1', '0.001');
    expect(prepared.find(walletA, 'lnbc1', '0.001')).toBeUndefined();
    prepared.remember(walletA, 'lnbc1', '0.001', {});
    expect(prepared.find(walletA, 'lnbc1', '0.001').idempotencyKey).not.toBe(
      first,
    );
  });

  it('keeps a limited number per wallet and ignores a missing owner', () => {
    const prepared = createPreparedPayments(2);
    prepared.remember(walletA, 'r1', '1', {});
    prepared.remember(walletA, 'r2', '1', {});
    prepared.remember(walletA, 'r3', '1', {});
    expect(prepared.find(walletA, 'r1', '1')).toBeUndefined();
    expect(prepared.find(walletA, 'r3', '1')).toBeDefined();
    for (const owner of [undefined, null, '']) {
      prepared.remember(owner, 'r1', '1', {});
      expect(prepared.find(owner, 'r1', '1')).toBeUndefined();
      expect(() => prepared.forget(owner, 'r1', '1')).not.toThrow();
    }
  });
});

describe('a payment whose answer was lost', () => {
  const wallet = 'hash of A';
  const payment = [wallet, 'lnbc1', '0.001'];

  it('is still open after the next estimate, until it went through', () => {
    const prepared = createPreparedPayments();
    prepared.remember(...payment, {id: 'first'});
    expect(prepared.find(...payment).openTries).toBe(0);
    prepared.startTry(...payment);
    prepared.remember(...payment, {id: 'refreshed'});
    expect(prepared.find(...payment).openTries).toBe(1);
    prepared.forget(...payment);
    prepared.remember(...payment, {});
    expect(prepared.find(...payment).openTries).toBe(0);
  });

  it('stays open when only a later try was refused', () => {
    const prepared = createPreparedPayments();
    prepared.remember(...payment, {});
    prepared.startTry(...payment);
    prepared.startTry(...payment);
    prepared.endRefusedTry(...payment);
    expect(prepared.find(...payment).openTries).toBe(1);
    prepared.endRefusedTry(...payment);
    prepared.endRefusedTry(...payment);
    expect(prepared.find(...payment).openTries).toBe(0);
  });

  it('keeps its key however many other estimates follow', () => {
    const prepared = createPreparedPayments(2);
    prepared.remember(...payment, {});
    const {idempotencyKey} = prepared.find(...payment);
    prepared.startTry(...payment);
    ['1', '2', '3', '4'].forEach(amount =>
      prepared.remember(wallet, 'lnbc1', amount, {}),
    );
    expect(prepared.find(...payment).idempotencyKey).toBe(idempotencyKey);
    expect(prepared.find(wallet, 'lnbc1', '1')).toBeUndefined();
    expect(prepared.find(wallet, 'lnbc1', '4')).toBeDefined();
  });

  it('does not push out the payment that is prepared now', () => {
    const prepared = createPreparedPayments(2);
    ['1', '2', '3'].forEach(amount => {
      prepared.remember(wallet, 'lnbc1', amount, {});
      prepared.startTry(wallet, 'lnbc1', amount);
    });
    prepared.remember(wallet, 'lnbc1', '4', {id: 'new'});
    expect(prepared.find(wallet, 'lnbc1', '4').response).toEqual({id: 'new'});
    expect(prepared.find(wallet, 'lnbc1', '1')).toBeDefined();
  });

  it('keeps its key without the price when the connections are closed', () => {
    const prepared = createPreparedPayments();
    prepared.remember(...payment, {id: 'first'});
    prepared.remember(wallet, 'lnbc1', '0.002', {id: 'only priced'});
    prepared.remember(wallet, 'lnbc1', '0.003', {id: 'refused'});
    const {idempotencyKey} = prepared.find(...payment);
    prepared.startTry(...payment);
    prepared.startTry(wallet, 'lnbc1', '0.003');
    prepared.endRefusedTry(wallet, 'lnbc1', '0.003');
    prepared.forgetPrices();
    expect(prepared.find(wallet, 'lnbc1', '0.002')).toBeUndefined();
    expect(prepared.find(wallet, 'lnbc1', '0.003')).toBeUndefined();
    expect(prepared.find(...payment).response).toBeUndefined();
    prepared.remember(...payment, {id: 'second'});
    expect(prepared.find(...payment)).toEqual({
      idempotencyKey,
      openTries: 1,
      response: {id: 'second'},
    });
  });

  it('ignores a try of a payment that is not on file', () => {
    const prepared = createPreparedPayments();
    prepared.startTry(...payment);
    prepared.startTry(undefined, 'lnbc1', '0.001');
    prepared.endRefusedTry(...payment);
    prepared.forgetPrices();
    expect(prepared.find(...payment)).toBeUndefined();
  });
});

describe('isLightningRefusal', () => {
  it.each([
    [{tag: 'InsufficientFunds', message: 'SdkError.InsufficientFunds'}],
    [{tag: 'InvalidInput', message: 'SdkError.InvalidInput'}],
    [{tag: 'InvalidUuid'}],
    [new Error('Insufficient funds')],
    [new Error('Invalid input: amount is too low')],
    ['Invalid UUID: x'],
  ])('reads %p as an answer given before anything was sent', error => {
    expect(isLightningRefusal(error)).toBe(true);
  });

  it.each([
    [{tag: 'NetworkError', message: 'SdkError.NetworkError'}],
    [{tag: 'SparkError', message: 'SdkError.SparkError'}],
    [{tag: 'Generic'}],
    [new Error('Network error: timeout')],
    [new Error('Spark error: insufficient funds in one of the leaves')],
    [undefined],
    [null],
  ])('does not read %p as one', error => {
    expect(isLightningRefusal(error)).toBe(false);
  });
});
