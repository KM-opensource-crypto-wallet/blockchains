import {
  getChangedOrderProblem,
  getOrderForm,
} from 'dok-wallet-blockchain-networks/helper/orderFunds';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/orderFunds.test.js
 */
const FORM = {
  selectedFromWallet: {clientId: 'w1'},
  selectedFromAsset: {_id: 'eth', address: '0x1'},
  amountFrom: '1',
  selectedToAsset: {_id: 'btc'},
  exchangeToAddress: 'bc1qme',
  amountTo: '0.03',
  selectedExchangeChain: {providerName: 'A'},
};
const ORDER = {orderForm: getOrderForm(FORM)};

it('takes an order that still shows what it was made for', () => {
  expect(getChangedOrderProblem(ORDER, FORM)).toBe('');
  // Not part of the order: a balance that was read again.
  expect(getChangedOrderProblem(ORDER, {...FORM, fromBalance: '5'})).toBe('');
});

it.each([
  ['the wallet', {selectedFromWallet: {clientId: 'w2'}}],
  ['the coin', {selectedFromAsset: {_id: 'usdt', address: '0x1'}}],
  ['its address', {selectedFromAsset: {_id: 'eth', address: '0x2'}}],
  ['the amount', {amountFrom: '2'}],
  ['the coin to get', {selectedToAsset: {_id: 'ltc'}}],
  ['the receiver', {exchangeToAddress: 'bc1qother'}],
  ['the amount to get', {amountTo: '0.04'}],
  ['the provider', {selectedExchangeChain: {providerName: 'B'}}],
])('stops when the form shows another %s', (_, change) => {
  expect(getChangedOrderProblem(ORDER, {...FORM, ...change})).toMatch(
    /changed after this order was made/,
  );
});

// A page left standing under the swap would send to the contract of the swap.
it('stops any other payment that a swap has replaced', () => {
  expect(getChangedOrderProblem(ORDER, FORM, false)).toMatch(
    /A swap was started after this payment/,
  );
  expect(getChangedOrderProblem({toAddress: '0x3'}, FORM, false)).toBe('');
  expect(getChangedOrderProblem(null, null, false)).toBe('');
});

// A payment opened over the swap page replaces its order.
it('stops when the payment to confirm is no order of a swap', () => {
  const problem = /changed after this order was made/;
  expect(getChangedOrderProblem({toAddress: '0x3'}, FORM)).toMatch(problem);
  expect(getChangedOrderProblem({}, FORM)).toMatch(problem);
  expect(getChangedOrderProblem(null, null)).toMatch(problem);
});
