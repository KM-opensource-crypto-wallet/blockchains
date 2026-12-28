/**
 * The least a Polkadot account can hold.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/polkadotMinimum.test.js
 */
import {
  getInvalidAddressMessage,
  leavesTooLittleDot,
  POLKADOT_MIN_BALANCE,
} from 'dok-wallet-blockchain-networks/helper/polkadotMinimum';

describe('leavesTooLittleDot', () => {
  it.each([
    // [balance, amount, fee, expected]
    ['10', '9.995', '0', true],
    ['10', '9.5', '0', false],
    ['10', '9.99', '0', false],
    ['10', '10', '0', false],
    // more than there is: another check says so
    ['10', '11', '0', false],
    // the fee counts
    ['10', '9.989', '0.002', true],
    ['10', '9.98', '0.002', false],
    // After Max the fee can turn out a little lower. What is left could not
    // pay for a payment of its own.
    ['10', '9.9990', '0.0009', false],
  ])('balance %s, amount %s, fee %s: %s', (balance, amount, fee, expected) => {
    expect(leavesTooLittleDot({balance, amount, fee})).toBe(expected);
  });

  it('takes the minimum the network reports', () => {
    const payment = {balance: '10', amount: '9.5'};
    expect(leavesTooLittleDot(payment)).toBe(false);
    expect(leavesTooLittleDot({...payment, minimum: '1'})).toBe(true);
  });

  // Staked DOT stays on the account, so nothing is lost with it.
  it('counts what stays on the account besides', () => {
    const payment = {balance: '4', amount: '3.995'};
    expect(leavesTooLittleDot(payment)).toBe(true);
    expect(leavesTooLittleDot({...payment, kept: '6'})).toBe(false);
    expect(leavesTooLittleDot({...payment, kept: '0.001'})).toBe(true);
    expect(leavesTooLittleDot({...payment, kept: undefined})).toBe(true);
    expect(leavesTooLittleDot({...payment, kept: '0'})).toBe(true);
  });

  it('is 0.01 DOT on Asset Hub', () => {
    expect(POLKADOT_MIN_BALANCE).toBe('0.01');
  });
});

it('says how a Polkadot address starts', () => {
  expect(getInvalidAddressMessage('polkadot')).toMatch(/starts with 1$/);
  expect(getInvalidAddressMessage('ethereum')).toBe('address is not valid');
});
