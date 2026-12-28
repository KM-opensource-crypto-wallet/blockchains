/**
 * What a token takes on a transfer, from the two amounts a test run gives.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tokenTransferFee.test.js
 */
import {toTokenTransferFee} from 'dok-wallet-blockchain-networks/helper/tokenTransferFee';

const fee = (left, received, decimals = 6) =>
  toTokenTransferFee({left, received, decimals});

it('gives both in the token', () => {
  expect(fee(100000000n, 98000000n)).toEqual({
    tokenFee: '2',
    receiverGets: '98',
  });
  expect(fee(100n, 0n, 0)).toEqual({tokenFee: '100', receiverGets: '0'});
});

it('gives nothing when there is no fee, or no clear answer', () => {
  expect(fee(100n, 100n)).toBeNull();
  expect(fee(100n, 120n)).toBeNull();
  expect(fee(0n, 0n)).toBeNull();
  expect(fee(100n, -5n)).toBeNull();
});

it('does not take the rounding of a token for a fee', () => {
  expect(fee(100000000n, 99999998n)).toBeNull();
  expect(fee(100n, 98n, 2)).toEqual({tokenFee: '0.02', receiverGets: '0.98'});
});
