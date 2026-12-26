/**
 * After a change of the currency no value in money of the old one stays.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/coinRate.test.js
 */
import {withoutRate} from 'dok-wallet-blockchain-networks/helper/coinRate';

it('drops the value of what is staked too', () => {
  const coin = {
    symbol: 'SOL',
    currencyRate: 100,
    totalCourse: '500.00',
    staking: [{amount: '10', fiatAmount: '1000.00', status: 'active'}],
  };
  expect(withoutRate(coin)).toEqual({
    symbol: 'SOL',
    currencyRate: 0,
    totalCourse: '0',
    stakingCourse: '0',
    totalBalanceCourse: '0',
    staking: [{amount: '10', fiatAmount: '0', status: 'active'}],
  });
});

it('adds no list to a coin without one', () => {
  expect(withoutRate({symbol: 'BTC'})).not.toHaveProperty('staking');
});
