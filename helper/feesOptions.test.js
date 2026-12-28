import {getPickedGasPrice} from 'dok-wallet-blockchain-networks/helper/feesOptions';

const options = [
  {title: 'Recommended', gasPrice: '10'},
  {title: 'Fast', gasPrice: '20'},
];

it.each([
  ['the picked one', options, 'fast', '20'],
  ['the first one when the picked one is not offered', options, 'rapid', '10'],
  ['nothing without options', null, 'fast', undefined],
  ['nothing for an empty list', [], 'fast', undefined],
])('is the gas price of %s', (_, list, type, expected) => {
  expect(getPickedGasPrice(list, type)).toBe(expected);
});
