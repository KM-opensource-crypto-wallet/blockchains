import {getSmallestPaymentProblem} from 'dok-wallet-blockchain-networks/helper/smallestPayment';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/smallestPayment.test.js
 */
const coin = (chain_name, symbol) => ({chain_name, symbol, decimal: 8});
const BTC = coin('bitcoin', 'BTC');

it.each([
  [BTC, '0.00000545', '0.00000546 BTC'],
  // The fee the user chose took all of it.
  [BTC, '0', '0.00000546 BTC'],
  [coin('bitcoin_taproot', 'BTC'), '0.000005', '0.00000546 BTC'],
  [coin('litecoin', 'LTC'), '0.00005459', '0.0000546 LTC'],
  [coin('dogecoin', 'DOGE'), '0.009', '0.01 DOGE'],
])('names the smallest payment: %j, %s', (currentCoin, amount, smallest) => {
  expect(getSmallestPaymentProblem({currentCoin, amount})).toBe(
    `The smallest payment this wallet sends is ${smallest}.`,
  );
});

it('says nothing when the amount is large enough, or on another network', () => {
  expect(
    getSmallestPaymentProblem({currentCoin: BTC, amount: '0.00000546'}),
  ).toBe('');
  expect(
    getSmallestPaymentProblem({
      currentCoin: coin('ethereum', 'ETH'),
      amount: '0',
    }),
  ).toBe('');
  expect(getSmallestPaymentProblem()).toBe('');
});
